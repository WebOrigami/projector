import { isUnpackable, keysFromPath, Tree } from "@weborigami/async-tree";
import { projectRootFromPath } from "@weborigami/language";
import * as path from "node:path";
import * as windowManager from "../app/windowManager.js";
import { getSitePath } from "../utilities.js";
import CommandFeatures from "./CommandFeatures.js";
import DebugFeatures from "./DebugFeatures.js";
import FileFeatures from "./FileFeatures.js";
import PageCommunication from "./PageCommunication.js";
import ProjectState from "./ProjectState.js";
import RunFeatures from "./RunFeatures.js";

// These should match the accelerators in app/menu.js.
const projectorAccelerators = [
  "CmdOrCtrl+L",
  "Shift+CmdOrCtrl+H",
  "CmdOrCtrl+[",
  "CmdOrCtrl+]",

  // We don't include these because they it's more important that they work in
  // Monaco, and user can use the `[` and `]` keys for navigation.

  // "CmdOrCtrl+Left",
  // "CmdOrCtrl+Right",
];

/**
 * Project state
 */
export default class Project extends CommandFeatures(
  DebugFeatures(
    RunFeatures(FileFeatures(PageCommunication(ProjectState(Object)))),
  ),
) {
  /**
   * Create a Project instance for the project root path, running in the given
   * window, in the given Projector application instance.
   *
   * To be used, the project must be loaded via loadProject(), which is async so
   * can't be called from the constructor.
   *
   * @param {string} rootPath
   * @param {import("electron").BrowserWindow} window
   * @param {import("../app/AppBase.js").default} projector
   */
  constructor(rootPath, window, projector) {
    super();
    this._rootPath = rootPath;
    this._window = window;
    this._projector = projector;

    // Internal state
    this._config = null;
    this._packageData = null;
    this._root = null;
    this._site = null;

    // State shared with the renderer
    Object.assign(this.state, {
      accelerators: [],
      projectName: "New project",
      sitePath: null,
    });
  }

  // Project window is closing
  async close() {
    await super.close();

    // Stop any file watching
    // @ts-ignore unwatch() does exist but isn't declared yet
    this._root?.unwatch();

    // Break connection to window
    /** @type {any} */ (this._window) = null;
  }

  get config() {
    return this._config;
  }

  async loadConfig() {
    const configFile = await this._root.get("projector.config.ori");
    this._config = isUnpackable(configFile) ? await configFile.unpack() : null;

    const commands = this._config?.commands || [];
    const projectAccelerators = commands
      .filter((command) => command.accelerator)
      .map((command) => command.accelerator);
    const accelerators = [...projectorAccelerators, ...projectAccelerators];

    await this.setState({ accelerators });
  }

  /**
   * (Re)load the project from the folder with the given root path.
   */
  async loadProject(startDebugger = true) {
    this._root = await projectRootFromPath(this._rootPath);

    // Watch for changes
    this._root.watch?.();

    this._packageData = await getPackageData(this._root);
    const projectName = getProjectName(this._root, this._packageData);

    const sitePath = getSitePath(this._packageData);
    this._site = null;

    await this.loadConfig();

    const projectSettings = await this._projector.getProjectSettings(this);
    const lastRunCrashed = projectSettings.lastRunCrashed || false;
    const recentCommands = projectSettings.recentCommands || [];

    // If in last session the user had an Untitled file and quit without saving,
    // the recentFiles list will contain `null`. It's too hard to avoid saving
    // that in the first place, so we filter it out here.
    const recentFiles = (projectSettings.recentFiles || []).filter(Boolean);

    let command;
    // Use last command if it exists, otherwise run site if that exists
    if (recentCommands.length > 0) {
      command = recentCommands.at(-1);
    } else if (sitePath) {
      command = `${sitePath}/`;
    } else {
      command = "";
    }

    await this.setState({
      command,
      lastRunCrashed,
      projectName,
      recentCommands,
      recentFiles,
      sitePath,
    });

    if (recentFiles.length > 0) {
      await this.loadMostRecentFile();
    } else if (sitePath && sitePath !== ".") {
      // No recent files, load the site file
      const absolutePath = path.join(this._root.path, sitePath);
      await this.loadFile(absolutePath);
    }

    if (startDebugger && !this.isDebuggerRunning()) {
      await this.startDebugger();
    }

    // Load the renderer index page
    await this._window.loadURL(`${this.state.origin}/_debugger/index.html`);

    // If the last run didn't crash, auto-run the last command
    if (!lastRunCrashed && command) {
      await this.run();
    }
  }

  get name() {
    return this.state.projectName;
  }

  async onChange(filePath) {
    if (!this._root) {
      // Project not loaded yet
      return;
    }

    const relativePath = path.relative(this._root.path, filePath);
    const keys = keysFromPath(relativePath);
    if (keys.length > 0 && keys[0].startsWith(".") && keys[0].endsWith("/")) {
      // Ignore changes in root-level dot folders like `.git`
      return;
    }

    if (relativePath === "package.json") {
      // Reload project: name or site may have changed
      console.log("Project changed, reloading...");
      await this.loadProject();
      await windowManager.addToRecentProjects(this); // in case name changed
      return;
    } else if (relativePath === "projector.config.ori") {
      console.log("Projector config changed, reloading...");
      await this.loadConfig();
      // HACK: Force menu update in case accelerators changed
      this._projector.createMenu();
    }

    if (filePath === this._filePath) {
      // Active file changed
      if (this.state.dirty) {
        // User has edited the current file; ignore external changes
      } else if (this.loadFileText(filePath) !== this.state.text) {
        // File changed externally; force reload through our normal path
        await this.loadMostRecentFile();
      }
    }

    // Run immediately
    this.run();
  }

  get root() {
    return this._root;
  }

  // Tell the app to save project-specific settings
  async saveSettings() {
    await this._projector.setProjectSettings(this, {
      lastRunCrashed: this.state.lastRunCrashed,
      recentCommands: this.state.recentCommands,
      recentFiles: this.state.recentFiles,
    });
  }

  async setState(changes) {
    const { newState, changed } = await super.setState(changes);

    if (
      changed.lastRunCrashed ||
      changed.recentCommands ||
      changed.recentFiles
    ) {
      await this.saveSettings();
    }

    if (changed.projectName || changed.pageTitle || changed.dirty) {
      updateWindow(this._window, this.state);
    }

    return { newState, changed };
  }

  // Return a promise for the loaded site
  get site() {
    if (!this._site) {
      if (this.state.sitePath) {
        // Load site from path
        this._site = loadSite(this._root, this.state.sitePath);
      } else {
        // Use root as site
        this._site = this._root;
      }
    }

    return this._site;
  }

  get sitePath() {
    return this.state.sitePath;
  }

  get window() {
    return this._window;
  }
}

function getProjectName(root, packageData) {
  if (packageData?.name) {
    return packageData.name;
  }

  // Name is the name of the root folder
  const rootPath = root.path;
  return path.basename(rootPath);
}

async function getPackageData(root) {
  const packageJson = await root?.get("package.json");

  // If we call unpack(), the file data will be cached. We work around that by
  // doing the parsing ourselves.
  let data;
  if (packageJson) {
    const text = new TextDecoder("utf-8").decode(packageJson);
    try {
      data = JSON.parse(text);
    } catch (error) {
      console.warn(`Parsing error reading ${root.path}/package.json`);
    }
  }

  return data;
}

async function loadSite(root, sitePath) {
  // Evaluate the site file to get the site object
  let site;
  try {
    site = await Tree.traversePath(root, sitePath);
    if (isUnpackable(site)) {
      site = await site.unpack();
    }
  } catch (error) {
    return null;
  }

  return site;
}

// Reflect project state in the window
function updateWindow(window, state) {
  try {
    let title = state.projectName;
    if (state.pageTitle && state.pageTitle !== "") {
      title += ` — ${state.pageTitle}`;
    }
    window.setTitle(title);
    window.setDocumentEdited(state.dirty);
  } catch (error) {
    console.error("Failed to update window state:", error);
  }
}
