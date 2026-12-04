import Utils from "./Utils";
import { Dialog } from "quasar";
import { resetZiniRunnerState } from "src/composables/useSettings";

//Runs a slow ZiNi algorithm (DeepChain or DOMS) in a web worker.
//Progress is written to runnerState (from createZiniRunnerState) so separate runners can run at the same time.
class ZiniWorkerRunner {
  constructor(
    workerType,
    runnerState,
    parameters,
    progressCallbacks,
    reportProgress
  ) {
    this.runnerState = runnerState;
    this.progressCallbacks = progressCallbacks;
    this.reportProgress = reportProgress;

    if (!window.Worker) {
      alert("Web workers not supported, please contact Llama if this happens.");
      throw new Error("Web workers not supported for slow ZiNi algorithms.");
    }

    const isDoms = workerType === "doms";

    resetZiniRunnerState(runnerState);
    runnerState.active = true;
    runnerState.title = isDoms
      ? "Running DOMS (Optimal)"
      : "Running DeepChain ZiNi";

    //Vite needs literal worker URLs to bundle them
    if (isDoms) {
      this.worker = new Worker(
        new URL("../workers/doms-worker.js", import.meta.url),
        {
          type: "module",
        }
      );
    } else {
      this.worker = new Worker(
        new URL("../workers/deepchain-worker.js", import.meta.url),
        {
          type: "module",
        }
      );
    }

    this.worker.onerror = (error) => {
      Dialog.create({
        title: "Alert",
        message: isDoms
          ? "Error occurred in web worker for DOMS ZiNi."
          : "Error occurred in web worker for DeepChain ZiNi.",
      });
    };

    this.worker.onmessage = this.handleMessage.bind(this);

    //A module worker loads asynchronously. If we post "begin" before the worker
    //has finished evaluating and registered its onmessage handler, the message can
    //be silently dropped (intermittently), leaving the run stuck. So we stash the
    //payload and only send it once the worker posts back "worker-ready".
    this.beginPayload = {
      command: "begin",
      parameters,
      deepReportProgress: reportProgress,
    };
  }

  handleMessage(event) {
    const message = event.data;

    /*
      Messages could be:
      Timing run complete
      Progress update (e.g. new board to display)
      Run complete
    */
    switch (message.type) {
      case "worker-ready":
        this.worker.postMessage(this.beginPayload);
        break;
      case "timing-run-done":
        this.timingRunDone(message.timingRun);
        break;
      case "eta-update":
        this.etaUpdate(message.totalSeconds, message.remainingSeconds);
        break;
      case "board-progress":
        this.updateBoardProgress(message.clicks);
        break;
      case "percentage-progress":
        this.updatePercentageProgress(message.percentage);
        break;
      case "iteration-update":
        this.updateIterationDisplay(message);
        break;
      case "log-update":
        this.addLogEntry(message.logEntry);
        break;
      case "run-complete":
        this.completeRun(message.result, message.durationSeconds);
        break;
      case "run-error":
        this.errorRun(message.error);
        break;
      default:
        throw new Error("disallowed message type");
    }
  }

  timingRunDone(timingRun) {
    this.runnerState.expectedDuration = Utils.formatTime(timingRun);
    this.runnerState.expectedFinishTime = Utils.timeInFuture(timingRun);
  }

  etaUpdate(totalSeconds, remainingSeconds) {
    this.runnerState.expectedDuration = Utils.formatTime(totalSeconds);
    this.runnerState.expectedFinishTime = Utils.timeInFuture(remainingSeconds);
  }

  updateBoardProgress(clicks) {
    if (this.progressCallbacks && this.progressCallbacks.onBoardProgress) {
      this.progressCallbacks.onBoardProgress(clicks);
    }
  }

  updatePercentageProgress(percentage) {
    this.runnerState.percentageProgress = `${percentage}%`;
    if (this.progressCallbacks && this.progressCallbacks.onPercentageProgress) {
      this.progressCallbacks.onPercentageProgress(percentage);
    }
  }

  //DeepChain sends a preformatted `iterations` string, DOMS sends `candidates` and `states` separately
  updateIterationDisplay({ iterations, candidates, states }) {
    if (iterations !== undefined) {
      this.runnerState.iterations = iterations;
    }
    if (candidates) {
      this.runnerState.candidates = `${candidates.processed}/${candidates.total}`;
    }
    if (states !== undefined) {
      this.runnerState.states = states.toLocaleString();
    }
  }

  addLogEntry(logEntry) {
    console.log(logEntry);
  }

  completeRun(result, durationSeconds) {
    console.log(`Finished in ${durationSeconds.toFixed(3)} seconds`);
    console.log(result);
    this.worker.terminate();
    this.runnerState.active = false;
    if (this.progressCallbacks && this.progressCallbacks.onCompleteRun) {
      this.progressCallbacks.onCompleteRun(result);
    }
  }

  errorRun(error) {
    this.worker.terminate();
    this.runnerState.active = false;
    if (this.progressCallbacks && this.progressCallbacks.onError) {
      this.progressCallbacks.onError(error);
    }
  }

  killWorker() {
    this.worker.terminate();
    this.runnerState.active = false;
  }
}

export default ZiniWorkerRunner;
