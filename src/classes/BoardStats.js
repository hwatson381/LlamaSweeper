import Algorithms from "./Algorithms";
import ChainZini from "./ChainZini";
import ZiniWorkerRunner from "./ZiniWorkerRunner";
import CONSTANTS from "src/includes/Constants";

import {
  statsObject,
  statsShow8Way,
  statsShowGZini,
  statsShowHZini,
  statsShowChain,
  statsShowWomZini,
  statsShowMaxEff,
  statsDeepChainRunnerState,
  statsDomsRunnerState,
} from "src/composables/useSettings";

const DOMS_MAX_STATES = 2000000;

class BoardStats {
  constructor(minesArray, statsWorkerManager) {
    this.mines = structuredClone(minesArray);
    this.clicks = [];
    this.moves = []; //Mouse movements, use separate array as this can get quite large
    this.buttonEvents = []; //Raw mouse/keyboard button presses and releases, used for RawVF export
    this.buttonsDown = { left: false, right: false };
    this.isWin = null;
    this.attributes = {
      //Other data that we should track related to the game
      //but doesn't fit neatly elsewhere.
      //Would we want to include fully details of the settings here?
      //Such as the variant and any variant specific settings?
      //Or maybe that goes elsewhere when we start looking at storing replays?
      noGuess: false,
      hintsUsed: false,
      variant: null,
      superClick: false, //superClick is the term used in rawvf for l-chord
      startSquaresUsed: false,
    };
    this.initialState = null; //Board state after any start squares were applied (null if none), so stats needn't search clicks for it
    this.statsWorkerManager = statsWorkerManager;
    this.gZini = null;
    this.gZiniPath = null;
    this.hZini = null;
    this.hZiniPath = null;
  }

  addLeft(x, y, xRaw, yRaw, time) {
    this.clicks.push({
      type: "left",
      x,
      y,
      xRaw,
      yRaw,
      time,
    });
  }

  addRight(x, y, xRaw, yRaw, time) {
    this.clicks.push({
      type: "right",
      x,
      y,
      xRaw,
      yRaw,
      time,
    });
  }

  addChord(x, y, xRaw, yRaw, time) {
    this.clicks.push({
      type: "chord",
      x,
      y,
      xRaw,
      yRaw,
      time,
    });
  }

  addWastedLeft(x, y, xRaw, yRaw, time) {
    this.clicks.push({
      type: "wasted_left",
      x,
      y,
      xRaw,
      yRaw,
      time,
    });
  }

  addWastedRight(x, y, xRaw, yRaw, time) {
    this.clicks.push({
      type: "wasted_right",
      x,
      y,
      xRaw,
      yRaw,
      time,
    });
  }

  addWastedChord(x, y, xRaw, yRaw, time) {
    this.clicks.push({
      type: "wasted_chord",
      x,
      y,
      xRaw,
      yRaw,
      time,
    });
  }

  //Generic event that isn't a normal click. countAs decides which stats bucket it falls into: left/right/chord/none
  addSpecial(subType, countAs, data, x, y, xRaw, yRaw, time) {
    this.clicks.push({
      type: "special",
      subType,
      countAs,
      data,
      x,
      y,
      xRaw,
      yRaw,
      time,
    });
  }

  setInitialState(tilesArray, startData) {
    const width = tilesArray.length;
    const height = tilesArray[0].length;
    const revealed = new Array(width)
      .fill(0)
      .map(() => new Array(height).fill(false));
    const flagged = new Array(width)
      .fill(0)
      .map(() => new Array(height).fill(false));

    for (let x = 0; x < width; x++) {
      for (let y = 0; y < height; y++) {
        const state = tilesArray[x][y].state;
        revealed[x][y] = typeof state === "number";
        flagged[x][y] = state === CONSTANTS.FLAG;
      }
    }

    this.initialState = {
      revealed,
      flagged,
      solved3bv: Algorithms.calc3bv(this.mines, tilesArray).solved3bv,
      //Stored on top of revealed/flagged because those can't say which squares were dug rather than revealed by an
      //opening. Chain ZiNi needs the digs as fixed seeds, and the stats subtract their click count from whole-board totals.
      startClicks: Algorithms.expandMultiOpen(
        { data: startData, time: 0 },
        this.mines
      ),
    };
  }

  addStartSquaresUsedAttribute() {
    this.attributes.startSquaresUsed = true;
  }

  //Chain input where each start dig is a fixed seed and each start flag is a placed flag
  getStartChainInput() {
    return ChainZini.convertClickPathToChainInput(
      this.initialState.startClicks,
      this.mines,
      false
    );
  }

  //Removes the clicks of a whole-board chain path that the start squares already account for
  filterChainPathForStart(clicks) {
    const startDigs = this.initialState.startClicks.filter(
      (c) => c.type === "left"
    );
    return clicks.filter((c) => {
      if (c.type === "right") {
        return !this.initialState.flagged[c.x][c.y];
      }
      if (c.type === "left") {
        return !startDigs.some((d) => d.x === c.x && d.y === c.y);
      }
      return true;
    });
  }

  //Synthetic start click used to put the start squares in front of a ZiNi replay path
  buildStartMultiOpen() {
    const startClicks = this.initialState.startClicks;
    const digs = startClicks
      .filter((c) => c.type === "left")
      .map((c) => ({ x: c.x, y: c.y }));
    const flags = startClicks
      .filter((c) => c.type === "right")
      .map((c) => ({ x: c.x, y: c.y }));
    const first = startClicks[0];

    return {
      type: "special",
      subType: "multi_open",
      countAs: "none",
      data: { digs, flags },
      x: first.x,
      y: first.y,
      xRaw: first.xRaw,
      yRaw: first.yRaw,
      time: 0,
    };
  }

  //Converts a whole-board chain/deepchain result into the remaining ZiNi after the start squares
  adjustChainResultForStart(name, result) {
    if (this.initialState === null) {
      return result;
    }

    const remaining = result.total - this.initialState.startClicks.length;
    const clicks = this.filterChainPathForStart(result.clicks);
    if (remaining !== clicks.length) {
      console.warn(
        `[partial zini] ${name}: remaining ${remaining} != path length ${clicks.length}`
      );
    }

    return { total: remaining, clicks };
  }

  addButtonEvent(button, isDown, xRaw, yRaw, time) {
    //Synthesize the missing transition (e.g. first click press in pregame) so presses and releases stay paired
    if (this.buttonsDown[button] === isDown) {
      this.buttonEvents.push({ button, isDown: !isDown, xRaw, yRaw, time });
    }

    this.buttonEvents.push({ button, isDown, xRaw, yRaw, time });
    this.buttonsDown[button] = isDown;
  }

  addMouseMove(xRaw, yRaw, time) {
    this.moves.push({
      type: "mouse_move",
      xRaw,
      yRaw,
      time,
    });
  }

  addMouseEnter(xRaw, yRaw, time) {
    this.moves.push({
      type: "mouse_enter",
      xRaw,
      yRaw,
      time,
    });
  }

  addMouseLeave(xRaw, yRaw, time) {
    this.moves.push({
      type: "mouse_leave",
      xRaw,
      yRaw,
      time,
    });
  }

  addHintUsed() {
    this.attributes.hintsUsed = true;
  }

  addNoGuessAttribute() {
    this.attributes.noGuess = true;
  }

  addVariantAttribute(variantInternalName) {
    this.attributes.variant = variantInternalName;
  }

  addSuperClickAttribute() {
    this.attributes.superClick = true;
  }

  makeRepeatFlagsWasted() {
    //If someone flags a correct square, unflags and then reflags
    // only the first flag should be "effective" and the reflag should be wasted

    //Performance note: this rescans the flags for every flag, so could be made faster with a grid of seen flags
    let onlyEffectiveFlags = this.clicks.filter(
      (click) => click.type === "right"
    );

    //Start flags are always correct, so any later flag on them is a repeat
    const startFlags =
      this.clicks.find(
        (click) => click.type === "special" && click.subType === "multi_open"
      )?.data.flags ?? [];

    for (let i = onlyEffectiveFlags.length - 1; i >= 0; i--) {
      const thisFlag = onlyEffectiveFlags[i];

      let firstFlagOccurenceOnSameSquare = onlyEffectiveFlags.findIndex(
        (click) => click.x === thisFlag.x && click.y === thisFlag.y
      );

      if (
        firstFlagOccurenceOnSameSquare !== i ||
        startFlags.some((f) => f.x === thisFlag.x && f.y === thisFlag.y)
      ) {
        thisFlag.type = "wasted_right";
      }
    }
  }

  calc3bv(tilesArray) {
    let { bbbv, solved3bv } = Algorithms.calc3bv(this.mines, tilesArray);

    this.bbbv = bbbv;
    this.solved3bv = solved3bv;
  }

  lateCalcForceZinis() {
    const partial = this.initialState !== null;

    let eightZiniResult = Algorithms.calcEightWayZini(
      this.mines,
      false,
      partial ? this.initialState.revealed : false,
      partial ? this.initialState.flagged : false
    );
    let chainZiniResult = ChainZini.calcNWayChainZini({
      mines: this.mines,
      numberOfIterations: 100,
      includeClickPath: true,
      ...(partial ? this.getStartChainInput() : {}),
    });
    if (partial) {
      chainZiniResult = this.adjustChainResultForStart(
        "100chain",
        chainZiniResult
      );
    }

    //WomZini can't take a starting state
    let womZiniResult = null;
    if (!partial) {
      //wom zini without correction
      let { womZini, womHzini } = Algorithms.calcWomZiniAndHZini(
        this.mines,
        false
      );
      //wom zini with correction
      let { womZini: cWomZini, womHzini: cWomHzini } =
        Algorithms.calcWomZiniAndHZini(this.mines, true);

      womZiniResult = {
        womZini,
        womHzini,
        cWomZini,
        cWomHzini,
      };
    }

    this.extractZiniResults(eightZiniResult, chainZiniResult, womZiniResult);
    this.updateMaxEffAndZiniDisplay();
  }

  getPttaLink() {
    let link = new URL(
      "https://pttacgfans.github.io/Minesweeper-ZiNi-Calculator/"
    );

    let boardDimensions = Algorithms.getPttaDimensionString(this.mines);

    link.searchParams.set("b", boardDimensions);

    const totalMines = this.mines.flat().filter((s) => s).length;

    if (totalMines != 0) {
      link.searchParams.set("m", Algorithms.getPttaMinesString(this.mines));
    }

    return link.href;
  }

  getOptimalZiNiLink() {
    let link = new URL("https://min-clicks.netlify.app/");

    let boardDimensions = Algorithms.getPttaDimensionString(this.mines);

    link.searchParams.set("b", boardDimensions);

    const totalMines = this.mines.flat().filter((s) => s).length;

    if (totalMines != 0) {
      link.searchParams.set("m", Algorithms.getPttaMinesString(this.mines));
    }

    return link.href;
  }

  calcStats(isWin, tilesArray) {
    const time = this.endTime;
    this.calc3bv(tilesArray);
    const solved3bv = this.solved3bv;
    const bbbv = this.bbbv;
    //With start squares, stats only count the board that was left for the player (initial3bv is 0 otherwise)
    const initial3bv =
      this.initialState !== null ? this.initialState.solved3bv : 0;
    const partialSolved3bv = solved3bv - initial3bv;
    const partialTotal3bv = bbbv - initial3bv;
    this.partial3bv = partialTotal3bv;
    const bbbvs = partialSolved3bv / time;

    const estTime = partialTotal3bv / bbbvs;

    this.deepZini = null;
    this.deepZiniPath = null;
    this.domsZini = null;
    this.domsZiniPath = null;
    this.domsError = false;
    this.womZini = null;
    this.womZiniPath = null;
    this.womHzini = null;
    this.womHziniPath = null;
    this.cWomZini = null;
    this.cWomZiniPath = null;
    this.cWomHzini = null;
    this.cWomHziniPath = null;

    //Counted per bucket rather than as clicks.length, since special clicks with countAs "none" aren't player clicks
    const counts = {
      left: 0,
      leftWasted: 0,
      chord: 0,
      chordWasted: 0,
      right: 0,
      rightWasted: 0,
    };
    const typeToCount = {
      left: "left",
      wasted_left: "leftWasted",
      chord: "chord",
      wasted_chord: "chordWasted",
      right: "right",
      wasted_right: "rightWasted",
    };
    for (const c of this.clicks) {
      const bucket =
        c.type === "special" ? typeToCount[c.countAs] : typeToCount[c.type];
      if (bucket !== undefined) {
        counts[bucket]++;
      }
    }

    const totalEffectiveClicks = counts.left + counts.chord + counts.right;
    const totalWastedClicks =
      counts.leftWasted + counts.chordWasted + counts.rightWasted;
    const totalClicks = totalEffectiveClicks + totalWastedClicks;

    const clicksObject = {
      total: totalClicks,
      effective: totalEffectiveClicks,
      wasted: totalWastedClicks,
      left: counts.left,
      leftWasted: counts.leftWasted,
      chord: counts.chord,
      chordWasted: counts.chordWasted,
      right: counts.right,
      rightWasted: counts.rightWasted,
      clicksPerSecond: (totalClicks / time).toFixed(3),
      effectiveClicksPerSecond: (totalEffectiveClicks / time).toFixed(3),
    };

    const eff = (100 * partialSolved3bv) / totalClicks;

    //STNB is calibrated for whole standard boards
    const stnb =
      this.initialState !== null ? null : this.calcStnb(time, solved3bv, bbbv);

    const thrp = Math.round((100 * partialSolved3bv) / totalEffectiveClicks);

    let rqp = null;
    if (isWin) {
      rqp = (time + 1) / bbbvs;
    } else {
      rqp = (estTime + 1) / bbbvs;
    }

    const corr = totalEffectiveClicks / totalClicks;

    const pttaLink = this.getPttaLink();
    const optimalZiNiLink = this.getOptimalZiNiLink();

    statsObject.value = {};

    if (isWin) {
      statsObject.value.isWonGame = true;
      statsObject.value.time = time.toFixed(3);
      statsObject.value.total3bv = partialTotal3bv;
      statsObject.value.bbbvs = bbbvs.toFixed(3);
      statsObject.value.eff = Math.round(eff);
      statsObject.value.maxEff = null;
      statsObject.value.strongMaxEff = null;
      statsObject.value.clicks = clicksObject;
      statsObject.value.eightZini = null;
      statsObject.value.gZini = null;
      statsObject.value.hZini = null;
      statsObject.value.chainZini = null;
      statsObject.value.womZini = null;
      statsObject.value.womHzini = null;
      statsObject.value.cWomZini = null;
      statsObject.value.cWomHzini = null;
      statsObject.value.pttaLink = pttaLink;
      statsObject.value.optimalZiNiLink = optimalZiNiLink;
      statsObject.value.deepZini = null;
      statsObject.value.domsZini = null;
      statsObject.value.domsError = false;
      statsObject.value.stnb = stnb !== null ? stnb.toFixed(3) : null;
      statsObject.value.thrp = Math.round(thrp);
      statsObject.value.rqp = rqp.toFixed(3);
      statsObject.value.corr = corr.toFixed(3);
    } else {
      statsObject.value.isWonGame = false;
      statsObject.value.time = time.toFixed(3);
      statsObject.value.estTime = estTime.toFixed(3);
      statsObject.value.solved3bv = partialSolved3bv;
      statsObject.value.total3bv = partialTotal3bv;
      statsObject.value.bbbvs = bbbvs.toFixed(3);
      statsObject.value.eff = Math.round(eff);
      statsObject.value.maxEff = null;
      statsObject.value.strongMaxEff = null;
      statsObject.value.clicks = clicksObject;
      statsObject.value.eightZini = null;
      statsObject.value.gZini = null;
      statsObject.value.hZini = null;
      statsObject.value.chainZini = null;
      statsObject.value.womZini = null;
      statsObject.value.womHzini = null;
      statsObject.value.cWomZini = null;
      statsObject.value.cWomHzini = null;
      statsObject.value.pttaLink = pttaLink;
      statsObject.value.optimalZiNiLink = optimalZiNiLink;
      statsObject.value.deepZini = null;
      statsObject.value.domsZini = null;
      statsObject.value.domsError = false;
      statsObject.value.stnb = stnb !== null ? stnb.toFixed(3) : null;
      statsObject.value.thrp = Math.round(thrp);
      statsObject.value.rqp = rqp.toFixed(3);
      statsObject.value.corr = corr.toFixed(3);
    }

    statsObject.value.attributes = {
      noGuess: this.attributes.noGuess,
      hintsUsed: this.attributes.hintsUsed,
      startSquaresUsed: this.attributes.startSquaresUsed,
      partialBoard: this.initialState !== null,
    };

    if (statsShowGZini.value) {
      this.calcGreedyZini();
    }
    if (statsShowHZini.value) {
      this.calcHumanZini();
    }

    this.calcZinisForStatsPanel();
  }

  //G ZiNi and H ZiNi are display only and are not used for max eff
  calcGreedyZini() {
    const partial = this.initialState !== null;
    const gZiniResult = Algorithms.calcGreedyZini(
      this.mines,
      false,
      partial ? this.initialState.revealed : false,
      partial ? this.initialState.flagged : false
    );
    this.gZini = gZiniResult.total;
    this.gZiniPath = gZiniResult.clicks;
    statsObject.value.gZini = this.gZini;
  }

  calcHumanZini() {
    const partial = this.initialState !== null;
    const hZiniResult = Algorithms.calcHumanZini(
      this.mines,
      false,
      partial ? this.initialState.revealed : false,
      partial ? this.initialState.flagged : false
    );
    this.hZini = hZiniResult.total;
    this.hZiniPath = hZiniResult.clicks;
    statsObject.value.hZini = this.hZini;
  }

  lateCalcDeepChainZini(completionCallback = false) {
    this.deepChainRunner?.killWorker();
    this.deepChainRunner = new ZiniWorkerRunner(
      "deepchain",
      statsDeepChainRunnerState,
      {
        mines: this.mines,
        analysisType: "separate",
        deepIterations: 5,
        progressType: "text",
        ...(this.initialState !== null ? this.getStartChainInput() : {}),
      },
      {
        onCompleteRun: (result) => {
          this.deepChainRunner = null;
          const adjusted = this.adjustChainResultForStart("deepchain", result);
          this.deepZini = adjusted.total;
          this.deepZiniPath = adjusted.clicks;

          this.updateMaxEffAndZiniDisplay();

          if (completionCallback) {
            completionCallback();
          }
        },
      },
      true
    );
  }

  //DOMS can't take a starting state, so it isn't run for partial boards
  lateCalcDomsZini(completionCallback = false) {
    if (this.initialState !== null) {
      return;
    }

    this.domsRunner?.killWorker();
    this.domsError = false;
    statsObject.value.domsError = false;

    //Same row-major layout as ZiNi Explorer's DOMS run
    const width = this.mines.length;
    const height = this.mines[0].length;
    const mines = new Uint8Array(width * height);
    for (let x = 0; x < width; x++) {
      for (let y = 0; y < height; y++) {
        mines[y * width + x] = this.mines[x][y] ? 1 : 0;
      }
    }

    this.domsRunner = new ZiniWorkerRunner(
      "doms",
      statsDomsRunnerState,
      {
        width,
        height,
        mines,
        maxStates: DOMS_MAX_STATES,
        sweepOrder: "auto",
        visualise: false,
        randomState: false,
        slow: false,
        slowMs: 0,
      },
      {
        onCompleteRun: (result) => {
          this.domsRunner = null;
          this.domsZini = result.totalClicks;
          this.domsZiniPath = result.clicks;

          this.updateMaxEffAndZiniDisplay();

          if (completionCallback) {
            completionCallback();
          }
        },
        onError: (error) => {
          this.domsRunner = null;
          this.domsError =
            error.kind === "state-limit"
              ? "Exceeded max states"
              : error.message || "DOMS failed";
          statsObject.value.domsError = this.domsError;
        },
      },
      true
    );
  }

  killZiniRunners() {
    this.deepChainRunner?.killWorker();
    this.deepChainRunner = null;
    this.domsRunner?.killWorker();
    this.domsRunner = null;
  }

  async calcZinisForStatsPanel() {
    if (!this.statsWorkerManager) return;

    const partial = this.initialState !== null;
    const includeEightWay = statsShowMaxEff.value || statsShow8Way.value;
    const include100Chain = statsShowMaxEff.value || statsShowChain.value;
    //Note womzini only shown by default for 3bv < 500, if this threshold changes also remember to update in PlayPage.vue.
    //WomZini can't take a starting state, so is skipped for partial boards
    const includeWomZini =
      !partial &&
      (statsShowMaxEff.value || statsShowWomZini.value) &&
      this.bbbv < 500;

    let eightZiniResult = null;
    let chainZiniResult = null;
    let womZiniResult = null;

    try {
      //try-catch required because await might throw error if it rejects
      if (includeEightWay) {
        eightZiniResult = await this.statsWorkerManager.calc8WayZiniInWorker(
          this.mines,
          partial ? this.initialState.revealed : false,
          partial ? this.initialState.flagged : false
        );
      }

      if (include100Chain) {
        chainZiniResult = await this.statsWorkerManager.calc100ChainInWorker(
          this.mines,
          partial ? this.initialState.startClicks : false
        );
        if (partial) {
          chainZiniResult = this.adjustChainResultForStart(
            "100chain",
            chainZiniResult
          );
        }
      }

      if (includeWomZini) {
        womZiniResult = await this.statsWorkerManager.calcWomZinisInWorker(
          this.mines
        );
      }

      this.extractZiniResults(eightZiniResult, chainZiniResult, womZiniResult);
      this.updateMaxEffAndZiniDisplay();
    } catch (err) {
      //Do nothing, probably means that the board changed
    }
  }

  extractZiniResults(eightZiniResult, chainZiniResult, womZiniResult) {
    if (eightZiniResult !== null) {
      this.eightZini = eightZiniResult.total;
      this.eightZiniPath = eightZiniResult.clicks;
    }

    if (chainZiniResult !== null) {
      this.chainZini = chainZiniResult.total;
      this.chainZiniPath = chainZiniResult.clicks;
    }

    if (womZiniResult !== null) {
      this.womZini = womZiniResult.womZini.total;
      this.womZiniPath = womZiniResult.womZini.clicks;
      this.womHzini = womZiniResult.womHzini.total;
      this.womHziniPath = womZiniResult.womHzini.clicks;

      this.cWomZini = womZiniResult.cWomZini.total;
      this.cWomZiniPath = womZiniResult.cWomZini.clicks;
      this.cWomHzini = womZiniResult.cWomHzini.total;
      this.cWomHziniPath = womZiniResult.cWomHzini.clicks;
    }
  }

  updateMaxEffAndZiniDisplay() {
    //recomputes max eff based on available stats
    const nonNullZinis = [
      this.chainZini,
      this.eightZini,
      this.womZini,
      this.cWomZini,
    ].filter((z) => z !== null);
    let bestZini;
    if (nonNullZinis.length !== 0) {
      bestZini = Math.min(...nonNullZinis);
    } else {
      bestZini = null;
    }

    if (!statsShowMaxEff.value) {
      bestZini = null;
    }

    let maxEff;
    if (bestZini !== null) {
      maxEff = ((100 * this.partial3bv) / bestZini).toFixed(0);
    } else {
      maxEff = null;
    }

    statsObject.value.eightZini = this.eightZini;
    statsObject.value.gZini = this.gZini;
    statsObject.value.hZini = this.hZini;
    statsObject.value.chainZini = this.chainZini;
    statsObject.value.womZini = this.womZini;
    statsObject.value.womHzini = this.womHzini;
    statsObject.value.cWomZini = this.cWomZini;
    statsObject.value.cWomHzini = this.cWomHzini;
    statsObject.value.bestZini = bestZini;
    statsObject.value.maxEff = maxEff;

    if (this.deepZini != null) {
      statsObject.value.deepZini = this.deepZini;
    }
    if (this.domsZini != null) {
      statsObject.value.domsZini = this.domsZini;
    }

    //Strong max eff only comes from the slow ZiNis, so bestZini (and the eff stat colouring) is unaffected
    const strongZinis = [this.deepZini, this.domsZini].filter((z) => z != null);
    if (strongZinis.length !== 0) {
      statsObject.value.strongMaxEff = (
        (100 * this.partial3bv) /
        Math.min(...strongZinis)
      ).toFixed(0);
    }
  }

  calcStnb(time, solved3bv, total3bv) {
    //Check board dimensions
    let width = this.mines.length;
    let height = this.mines[0].length;
    const totalMines = this.mines.flat().filter((s) => s).length;

    let mode;

    if (width === 9 && height === 9 && totalMines === 10) {
      mode = 1; //Beginner
    } else if (width === 16 && height === 16 && totalMines === 40) {
      mode = 2; //Intermediate
    } else if (
      (width === 30 && height === 16 && totalMines === 99) ||
      (width === 16 && height === 30 && totalMines === 99)
    ) {
      mode = 3; //Expert
    } else {
      return null; //Not a standard board, so STNB can't be calculated
    }

    //Formula from https://minesweeper.fandom.com/wiki/STNB
    //note - STNB is very confusing. Arbiter/Minesweepergame/saolei all seem to do it slightly differently
    let stnb =
      (87.42 * mode ** 2 - 155.829 * mode + 115.708) /
      (time ** 1.7 / solved3bv / (solved3bv / total3bv) ** 0.5);

    //extra note. Another way to do STNB for partial games would be to use Estimated Time instead of time.
    //This is equivalent to the below. Note ^0.7 in the formula instead of 0.5. 0.7 comes from doing a lot of maths with rearranging stuff (ends up being 1.7 - 0.7).
    //let stnb = (87.420 * (mode ** 2) - 155.829 * mode + 115.708) / ((estTime ** 1.7) / solved3bv / ((solved3bv / total3bv) ** 0.7));

    return stnb;
  }

  addEndTime(time, isWin) {
    this.isWin = isWin;
    this.endTime = time;
  }

  addMeanMines(meanMineStates) {
    this.meanMineStates = structuredClone(meanMineStates);

    //Reset activeness of mines (defensive)
    this.meanMineStates.forEach((c) =>
      c.forEach((cell) => (cell.isActive = false))
    );
  }
}

export default BoardStats;
