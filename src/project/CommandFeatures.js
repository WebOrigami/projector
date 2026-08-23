import { spawn } from "child_process";
import { dialog } from "electron";

// const evaluatorPath = new URL("evaluateExpression.js", import.meta.url)
//   .pathname;
const oriPath = new URL(
  "../../node_modules/@weborigami/origami/src/cli/cli.js",
  import.meta.url,
).pathname;

export default function CommandFeatures(Base) {
  return class extends Base {
    constructor(...args) {
      super(...args);

      // State shared with the renderer
      Object.assign(this.state, {
        // True if a command is in progress
        operationInProgress: false,
      });
    }

    async runCommand(index) {
      await this.setState({
        operationInProgress: true,
      });

      const command = this.config?.commands?.[index];
      if (!command) {
        console.warn(`No command found at index ${index}`);
        return;
      }

      let operationOutput = null;

      const expression = `projector.config.ori/commands[${index}].click()`;
      const promise = new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [oriPath, expression], {
          cwd: this._rootPath,
          env: {
            ...process.env,
            ELECTRON_RUN_AS_NODE: "1",
          },
          stdio: "pipe",
        });

        child.stdout.on("data", (data) => {
          operationOutput ??= "";
          operationOutput += data.toString();
        });

        child.stderr.on("data", (data) => {
          console.error(data.toString());
        });

        child.on("close", (code) => {
          if (code === 0) {
            resolve();
          } else {
            reject(new Error(`Command exited with code ${code}`));
          }
        });
      });

      try {
        await promise;
      } finally {
        await this.setState({
          operationInProgress: false,
        });

        if (operationOutput) {
          await dialog.showMessageBox(this._window, {
            buttons: ["OK"],
            detail: operationOutput,
            message: command.label,
          });
        }
      }
    }
  };
}
