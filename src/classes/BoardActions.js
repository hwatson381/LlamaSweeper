import CONSTANTS from "src/includes/Constants";
import playSound from "src/includes/Sounds";
import Algorithms from "./Algorithms";

import {
  statsRunDeepChain,
  statsRunDoms,
  chordingButtons,
  flagToggleShowReset,
  flagToggleLocationClass,
  flagToggleActive,
  mobileResetGuard,
  mobileModeEnabled,
  mobileScrollSetting,
  mobileDelayForEnableScroll,
  flagToggleWithOpenings,
  flagToggleOpeningFlash,
  mobileDelayForOpeningFlagToggle,
  soundEffectsEnabled,
  meanMineClickBehaviour,
} from "src/composables/useSettings";

class BoardActions {
  constructor(board) {
    this.board = board;

    this.temporarilyDisableMobileResetButton = false;
    this.modeFlashTimeout = null;
  }

  attemptFlag(
    unflooredTileX,
    unflooredTileY,
    includeInStats = false,
    hasSoundEffect = false
  ) {
    let time = this.board.getTime();

    let { tileX, tileY } = this.board.unflooredToFlooredTileCoords(
      unflooredTileX,
      unflooredTileY
    );

    if (!this.board.checkCoordsInBounds(tileX, tileY)) {
      //Click not on board, exit (doesn't count as wasted click)
      return;
    }

    if (this.board.tilesArray[tileX][tileY].state === CONSTANTS.UNREVEALED) {
      //Flag the square
      hasSoundEffect && soundEffectsEnabled.value && playSound("flag");
      this.board.tilesArray[tileX][tileY].state = CONSTANTS.FLAG;
      this.board.unflagged--;
      if (
        this.board.mines[tileX][tileY] ||
        (this.board.variant === "mean openings" &&
          this.board.meanOpenings.meanMineStates[tileX][tileY].isMine)
      ) {
        //Flags on correct square count towards effective clicks
        includeInStats &&
          this.board.stats.addRight(
            tileX,
            tileY,
            unflooredTileX,
            unflooredTileY,
            time
          );
      } else {
        //Flags on incorrect square are wasted
        includeInStats &&
          this.board.stats.addWastedRight(
            tileX,
            tileY,
            unflooredTileX,
            unflooredTileY,
            time
          );
      }

      if (this.board.boardHint.hintActive) {
        const suppressDraw = true;
        this.board.boardHint.hideHint(suppressDraw);
      }
    } else if (this.board.tilesArray[tileX][tileY].state === CONSTANTS.FLAG) {
      //Unflag a square
      hasSoundEffect && soundEffectsEnabled.value && playSound("flag");
      this.board.tilesArray[tileX][tileY].state = CONSTANTS.UNREVEALED;
      this.board.unflagged++;
      includeInStats &&
        this.board.stats.addWastedRight(
          tileX,
          tileY,
          unflooredTileX,
          unflooredTileY,
          time
        );

      if (this.board.boardHint.hintActive) {
        const suppressDraw = true;
        this.board.boardHint.hideHint(suppressDraw);
      }
    } else {
      //Wasted flag input
      includeInStats &&
        this.board.stats.addWastedRight(
          tileX,
          tileY,
          unflooredTileX,
          unflooredTileY,
          time
        );
    }
  }

  attemptChordOrDig(
    unflooredTileX,
    unflooredTileY,
    touchIdentifier,
    eventTimestamp
  ) {
    let time = this.board.getTime();

    let { tileX, tileY } = this.board.unflooredToFlooredTileCoords(
      unflooredTileX,
      unflooredTileY
    );

    if (!this.board.checkCoordsInBounds(tileX, tileY)) {
      //Click not on board, exit (doesn't count as wasted click)
      this.board.boardInput.updateDepressedSquares(
        tileX,
        tileY,
        false,
        touchIdentifier
      ); //Undepress square as we have just done leftMouseUp
      return;
    }

    if (typeof this.board.tilesArray[tileX][tileY].state === "number") {
      //Attempt chord tile
      this.attemptChordOnly(unflooredTileX, unflooredTileY, touchIdentifier);
    } else if (
      this.board.tilesArray[tileX][tileY].state === CONSTANTS.UNREVEALED ||
      this.board.tilesArray[tileX][tileY].state === CONSTANTS.FLAG
    ) {
      //Attempt to dig tile
      //We also take this path for flags as otherwise the square won't get undepressed on mobile
      this.attemptDigOnly(
        unflooredTileX,
        unflooredTileY,
        touchIdentifier,
        eventTimestamp
      );
    } else {
      //Note - this possibly doesn't get hit since flags are handled in previous condition
      this.board.stats.addWastedLeft(
        tileX,
        tileY,
        unflooredTileX,
        unflooredTileY,
        time
      );
    }
  }

  attemptChordOnly(unflooredTileX, unflooredTileY, touchIdentifier) {
    let time = this.board.getTime();

    let { tileX, tileY } = this.board.unflooredToFlooredTileCoords(
      unflooredTileX,
      unflooredTileY
    );

    this.board.boardInput.updateDepressedSquares(
      tileX,
      tileY,
      false,
      touchIdentifier
    ); //Undepress square as we have just done leftMouseUp

    //expire the chord for l+r so that releasing let click afterwards doesn't do a dig
    if (touchIdentifier === "mouse" && chordingButtons.value === "l+r") {
      this.board.boardInput.lrChordingState.hoverType = "empty";
    }

    if (!this.board.checkCoordsInBounds(tileX, tileY)) {
      //Click not on board, exit (doesn't count as wasted click)
      return;
    }

    if (typeof this.board.tilesArray[tileX][tileY].state === "number") {
      //Attempt chord tile (can only happen on a number, otherwise wasted)
      this.chord(
        tileX,
        tileY,
        true,
        time,
        unflooredTileX,
        unflooredTileY,
        true
      );
    } else {
      this.board.stats.addWastedChord(
        tileX,
        tileY,
        unflooredTileX,
        unflooredTileY,
        time
      );
    }
  }

  attemptDigOnly(
    unflooredTileX,
    unflooredTileY,
    touchIdentifier,
    eventTimestamp
  ) {
    let time = this.board.getTime();

    let { tileX, tileY } = this.board.unflooredToFlooredTileCoords(
      unflooredTileX,
      unflooredTileY
    );

    this.board.boardInput.updateDepressedSquares(
      tileX,
      tileY,
      false,
      touchIdentifier
    ); //Undepress square as we have just done leftMouseUp

    if (!this.board.checkCoordsInBounds(tileX, tileY)) {
      //Click not on board, exit (doesn't count as wasted click)
      return;
    }

    if (this.board.tilesArray[tileX][tileY].state === CONSTANTS.UNREVEALED) {
      //Attempt to dig tile, although this behaviour may be changed on mean openings mode
      let doDig = true;

      if (
        this.board.variant === "mean openings" &&
        this.board.meanOpenings.meanMineStates[tileX][tileY].isMine
      ) {
        //Clicked on a mean mine. So this either blasts, flags, shields or ignores depending on settings

        if (meanMineClickBehaviour.value === "blast") {
          //Do nothing as we will blast later since doDig is set
          doDig = true; //defensive
        } else if (meanMineClickBehaviour.value === "flag") {
          //Click becomes a flag instead
          doDig = false;
          this.board.tilesArray[tileX][tileY].state = CONSTANTS.FLAG;
          this.board.unflagged--;
          this.board.stats.addRight(
            tileX,
            tileY,
            unflooredTileX,
            unflooredTileY,
            time
          );
        } else if (meanMineClickBehaviour.value === "shield") {
          //Waste if click occurred within 0.5s, otherwise blast
          if (
            eventTimestamp <=
            this.board.meanOpenings.meanMineStates[tileX][tileY]
              .changedToMineTimestamp +
              500
          ) {
            //Click occured soon after mean mine was placed, click just gets wasted
            doDig = false;
            this.board.stats.addWastedLeft(
              tileX,
              tileY,
              unflooredTileX,
              unflooredTileY,
              time
            );
          } else {
            //Click happened after, so should blast
            doDig = true; //defensive
          }
        } else if (
          meanMineClickBehaviour.value === "ignore" ||
          meanMineClickBehaviour.value === "chordable"
        ) {
          doDig = false;
          //Not sure whether it is best to waste click or ignore it entirely. I've chosen to waste as maybe people care about clicks per second stat.
          this.board.stats.addWastedLeft(
            tileX,
            tileY,
            unflooredTileX,
            unflooredTileY,
            time
          );
        } else {
          throw new Error("illegal value for meanMineClickBehaviour");
        }
      }

      if (doDig) {
        this.openTile(tileX, tileY, true);
        this.board.stats.addLeft(
          tileX,
          tileY,
          unflooredTileX,
          unflooredTileY,
          time
        );
      }
    } else {
      this.board.stats.addWastedLeft(
        tileX,
        tileY,
        unflooredTileX,
        unflooredTileY,
        time
      );
    }
  }

  attemptFlagOrChord(unflooredTileX, unflooredTileY, touchIdentifier) {
    let time = this.board.getTime();

    let { tileX, tileY } = this.board.unflooredToFlooredTileCoords(
      unflooredTileX,
      unflooredTileY
    );

    //Undepress square as we have just done ended a touch input
    //Note that flag touch inputs on numbers will depress surrounding squares as this does a chord
    this.board.boardInput.updateDepressedSquares(
      tileX,
      tileY,
      false,
      touchIdentifier
    );

    if (!this.board.checkCoordsInBounds(tileX, tileY)) {
      //Click not on board, exit (doesn't count as wasted click)
      return;
    }

    if (typeof this.board.tilesArray[tileX][tileY].state === "number") {
      //Attempt chord tile
      this.chord(
        tileX,
        tileY,
        true,
        time,
        unflooredTileX,
        unflooredTileY,
        true
      );
    } else {
      //Try to flag the square
      //Code is slightly scuffed since this repeats some checks (such as square inbounds), but I'm too lazy to fix
      this.attemptFlag(unflooredTileX, unflooredTileY, true, true);
    }
  }

  applyStartReveal(data, hasSoundEffect = false) {
    //Opens the digs and flags the mines. Doesn't touch stats, so safe to reuse in replays.
    hasSoundEffect && soundEffectsEnabled.value && playSound("dig");

    for (const flag of data.flags) {
      if (
        this.board.tilesArray[flag.x][flag.y].state === CONSTANTS.UNREVEALED
      ) {
        this.board.tilesArray[flag.x][flag.y].state = CONSTANTS.FLAG;
        this.board.unflagged--;
      }
    }

    for (const dig of data.digs) {
      this.openTile(dig.x, dig.y);
    }
  }

  doStartMultiOpen(data, tileX, tileY, xRaw, yRaw) {
    this.applyStartReveal(data, true);
    this.board.stats.addSpecial(
      "multi_open",
      "none",
      data,
      tileX,
      tileY,
      xRaw,
      yRaw,
      this.board.getTime()
    );
    this.board.stats.setInitialState(this.board.tilesArray, data);
  }

  openTile(x, y, hasSoundEffect = false, deferZeroExpansion = false) {
    if (!this.board.checkCoordsInBounds(x, y)) {
      return; //ignore squares outside board
    }

    //Opens a square, possibly triggering an opening to be expanded
    if (this.board.tilesArray[x][y].state !== CONSTANTS.UNREVEALED) {
      return;
    }

    const isNormalMine = this.board.mines[x][y];
    const isMeanMine =
      this.board.variant === "mean openings" &&
      this.board.meanOpenings.meanMineStates[x][y].isMine &&
      this.board.meanOpenings.meanMineStates[x][y].isActive;

    if (isNormalMine || isMeanMine) {
      this.board.tilesArray[x][y].state = CONSTANTS.MINERED;
      this.board.blasted = true;
    } else {
      hasSoundEffect && soundEffectsEnabled.value && playSound("dig");
      const number = this.getNumberSurroundingMines(x, y);
      this.board.tilesArray[x][y].state = number;
      if (
        mobileModeEnabled.value &&
        (((mobileScrollSetting.value === "enclosed nf" ||
          mobileScrollSetting.value === "enclosed flag" ||
          mobileScrollSetting.value === "zero") &&
          mobileDelayForEnableScroll.value !== 0) ||
          (flagToggleWithOpenings.value &&
            mobileDelayForOpeningFlagToggle.value !== 0))
      ) {
        //Track timestamp of when a tile was revealed as they only become scrollable after a delay for the relevant mobile settings
        //We probably don't need all these if conditions, but I've left them in for clarity as to when this applies.
        //This is also used in a similar way for flag toggling by tapping openings
        this.board.tilesArray[x][y].revealedTimeForMobileGuardedBehaviour =
          this.board.getTime();
      }
      this.board.openedTiles++;

      if (this.board.gameStage === "running") {
        this.board.boardHint.lastSquaresChangedForAutoHint.push({ x, y });
      }

      //Expand an opening if this is a zero tile
      if (number === 0) {
        if (this.board.variant === "mean openings") {
          this.board.meanOpenings.unprocessedMeanZeros.push({ x, y });
        }
        if (!deferZeroExpansion) {
          this.openZeroArea(x, y);
        }
      }
    }

    if (this.board.boardHint.hintActive) {
      const suppressDraw = true;
      this.board.boardHint.hideHint(suppressDraw);
    }
  }

  openZeroArea(startX, startY) {
    //Iterative method to expand openings in order to prevent stack overflow bug that occurred when doing recursively

    const width = this.board.tilesArray.length;
    const height = this.board.tilesArray[0].length;

    const queue = [startX * height + startY];
    let head = 0;

    while (head < queue.length) {
      const index = queue[head++];
      const x = Math.floor(index / height);
      const y = index % height;

      for (let i = x - 1; i <= x + 1; i++) {
        if (i < 0 || i >= width) {
          continue;
        }

        for (let j = y - 1; j <= y + 1; j++) {
          if (j < 0 || j >= height || (i === x && j === y)) {
            continue;
          }

          const tile = this.board.tilesArray[i][j];

          if (tile.state === CONSTANTS.FLAG) {
            //Openings annihilate neighbouring flags
            tile.state = CONSTANTS.UNREVEALED;
            this.board.unflagged++;
          }

          if (tile.state === CONSTANTS.UNREVEALED) {
            // Prevent openTile() from recursively starting another zero expansion.
            this.openTile(i, j, false, true);

            if (this.board.tilesArray[i][j].state === 0) {
              queue.push(i * height + j);
            }
          }
        }
      }
    }
  }

  chord(
    x,
    y,
    includeInStats = false,
    time = 0,
    unflooredX = undefined,
    unflooredY = undefined,
    hasSoundEffect = false
  ) {
    if (!this.board.checkCoordsInBounds(x, y)) {
      return; //ignore squares outside board
    }

    if (typeof this.board.tilesArray[x][y].state !== "number") {
      return; //Can only chord numbers
    }

    const isChordedTileZero = this.board.tilesArray[x][y].state === 0;

    if (!isChordedTileZero) {
      hasSoundEffect && soundEffectsEnabled.value && playSound("chord");
    }

    if (
      this.board.tilesArray[x][y].state ===
        this.getNumberSurroundingFlags(x, y) ||
      isChordedTileZero
    ) {
      let hadUnrevealedNeighbour = false;

      //Correct number of flags (or a zero tile), so do chord
      for (let i = x - 1; i <= x + 1; i++) {
        for (let j = y - 1; j <= y + 1; j++) {
          if (i === x && j === y) {
            continue; //don't open square itself
          }
          if (!this.board.checkCoordsInBounds(i, j)) {
            continue; //ignore squares outside board
          }
          if (
            isChordedTileZero &&
            this.board.tilesArray[i][j].state === CONSTANTS.FLAG
          ) {
            //Note that this code path won't ever be hit in normal scenarios, because we use the openZeroArea method to expand zeros which handles annihilating flags and everything
            this.board.tilesArray[i][j].state = CONSTANTS.UNREVEALED;
            this.board.unflagged++;
          }
          const isChordableMeanMine =
            this.board.variant === "mean openings" &&
            meanMineClickBehaviour.value === "chordable" &&
            this.board.meanOpenings.meanMineStates[i][j].isMine &&
            this.board.meanOpenings.meanMineStates[i][j].isActive;
          if (
            this.board.tilesArray[i][j].state === CONSTANTS.UNREVEALED &&
            !isChordableMeanMine
          ) {
            this.openTile(i, j);
            hadUnrevealedNeighbour = true;
          }
        }
      }
      if (includeInStats) {
        if (hadUnrevealedNeighbour) {
          this.board.stats.addChord(x, y, unflooredX, unflooredY, time);
        } else {
          this.board.stats.addWastedChord(x, y, unflooredX, unflooredY, time);
        }
      }
    } else {
      if (includeInStats) {
        this.board.stats.addWastedChord(x, y, unflooredX, unflooredY, time);
      }
    }
  }

  getNumberSurroundingMines(x, y, includeMeanMines = false) {
    let count = 0;
    for (let i = x - 1; i <= x + 1; i++) {
      for (let j = y - 1; j <= y + 1; j++) {
        if (i === x && j === y) {
          continue; //dont count square itself
        }
        if (!this.board.checkCoordsInBounds(i, j)) {
          continue; //ignore squares outside board
        }
        const isNormalMine = this.board.mines[i][j];
        const isMeanMine =
          includeMeanMines &&
          this.board.meanOpenings.meanMineStates[i][j].isMine &&
          this.board.meanOpenings.meanMineStates[i][j].isActive;
        if (isNormalMine || isMeanMine) {
          count++;
        }
      }
    }

    return count;
  }

  getNumberSurroundingFlags(x, y) {
    let count = 0;
    for (let i = x - 1; i <= x + 1; i++) {
      for (let j = y - 1; j <= y + 1; j++) {
        if (i === x && j === y) {
          continue; //dont count square itself
        }
        if (!this.board.checkCoordsInBounds(i, j)) {
          continue; //ignore squares outside board
        }

        const isChordableMeanMine =
          this.board.variant === "mean openings" &&
          meanMineClickBehaviour.value === "chordable" &&
          this.board.meanOpenings.meanMineStates[i][j].isMine &&
          this.board.meanOpenings.meanMineStates[i][j].isActive;

        if (
          this.board.tilesArray[i][j].state === CONSTANTS.FLAG ||
          isChordableMeanMine
        ) {
          count++;
        }
      }
    }

    return count;
  }

  doLose() {
    const finalTime = this.board.getTime();
    soundEffectsEnabled.value && playSound("lose");
    this.blast();
    this.board.gameStage = "lost";
    this.board.stats.addEndTime(finalTime, false);
    this.board.stats.makeRepeatFlagsWasted();
    if (this.board.variant === "mean openings") {
      this.board.stats.addMeanMines(this.board.meanOpenings.meanMineStates);
    }
    this.board.boardInput.clearAllDepressedSquares();
    this.board.boardRenderer.clearTimerTimeout();
    this.board.integerTimer = Math.floor(finalTime);
    this.board.calculateAndDisplayStats(false);
    this.autoRunSlowZinis(false);
    const progressOver75Percent =
      this.board.stats.solved3bv / this.board.stats.bbbv >= 0.75;
    this.flagToggleShowReset(progressOver75Percent ? 350 : 250);
    this.board.boardHint.showAutoHintIfNeeded();
  }

  blast() {
    for (let x = 0; x < this.board.width; x++) {
      for (let y = 0; y < this.board.height; y++) {
        const isNormalMine = this.board.mines[x][y];
        const isMeanMine =
          this.board.variant === "mean openings" &&
          this.board.meanOpenings.meanMineStates[x][y].isMine &&
          this.board.meanOpenings.meanMineStates[x][y].isActive;

        if (
          (isNormalMine || isMeanMine) &&
          this.board.tilesArray[x][y].state !== CONSTANTS.FLAG &&
          this.board.tilesArray[x][y].state !== CONSTANTS.MINERED
        ) {
          this.board.tilesArray[x][y].state = CONSTANTS.MINE;
        }

        if (
          !(isNormalMine || isMeanMine) &&
          this.board.tilesArray[x][y].state === CONSTANTS.FLAG
        ) {
          this.board.tilesArray[x][y].state = CONSTANTS.MINEWRONG;
        }
      }
    }
  }

  doWin() {
    const finalTime = this.board.getTime();
    soundEffectsEnabled.value && playSound("win");
    this.markRemainingFlags();
    this.board.gameStage = "won";
    this.board.stats.addEndTime(finalTime, true);
    this.board.stats.makeRepeatFlagsWasted();
    if (this.board.variant === "mean openings") {
      this.board.stats.addMeanMines(this.board.meanOpenings.meanMineStates);
    }
    this.board.boardInput.clearAllDepressedSquares();
    this.board.boardRenderer.clearTimerTimeout();
    this.board.integerTimer = Math.floor(finalTime);
    this.board.calculateAndDisplayStats(true);
    this.autoRunSlowZinis(true);
    this.flagToggleShowReset(450);
  }

  //Run settings are "eff win", "eff always", "any win", "any always" or "never"/"hidden"
  shouldAutoRun(runSetting, isWin) {
    const isEffBoards = this.board.variant === "eff boards";
    switch (runSetting) {
      case "eff win":
        return isEffBoards && isWin;
      case "eff always":
        return isEffBoards;
      case "any win":
        return isWin;
      case "any always":
        return true;
      default:
        return false;
    }
  }

  autoRunSlowZinis(isWin) {
    const stats = this.board.stats;
    if (this.shouldAutoRun(statsRunDeepChain.value, isWin)) {
      stats.lateCalcDeepChainZini();
    }
    //Huge boards would likely exceed DOMS max states, so they are left for a manual run
    if (
      this.shouldAutoRun(statsRunDoms.value, isWin) &&
      stats.initialState === null &&
      !Algorithms.isLikelyTooLargeForDoms(stats.mines, stats.bbbv)
    ) {
      stats.lateCalcDomsZini();
    }
  }

  markRemainingFlags() {
    for (let x = 0; x < this.board.width; x++) {
      for (let y = 0; y < this.board.height; y++) {
        const isNormalMine = this.board.mines[x][y];
        const isMeanMine =
          this.board.variant === "mean openings" &&
          this.board.meanOpenings.meanMineStates[x][y].isMine &&
          this.board.meanOpenings.meanMineStates[x][y].isActive;

        if (
          (isNormalMine || isMeanMine) &&
          this.board.tilesArray[x][y].state === CONSTANTS.UNREVEALED
        ) {
          this.board.tilesArray[x][y].state = CONSTANTS.FLAG;
        }
      }
    }

    this.board.unflagged = 0;
  }

  checkWin() {
    if (
      this.board.width * this.board.height - this.board.mineCount ===
      this.board.openedTiles
    ) {
      return true;
    } else {
      return false;
    }
  }

  flagToggleShowReset(delay = 500) {
    flagToggleShowReset.value = true;

    if (
      flagToggleLocationClass.value === "toggle-hidden-reset" &&
      mobileResetGuard.value
    ) {
      this.temporarilyDisableMobileResetButton = true;
      //Note that there is a possible bug where the user could
      //reset (with face) and blast within 0.5s, and then the timeout
      //would apply for a different game than intended.
      //We won't fix as this won't be an issue in practise.
      setTimeout(() => {
        this.temporarilyDisableMobileResetButton = false;
      }, delay);
    }
  }

  switchModeFromOpeningTap() {
    //Have slight delay to prevent possible bugs with changing mode half-way through handlePointerInput
    setTimeout(() => {
      this.board.toggleFlagButton();
      if (flagToggleOpeningFlash.value) {
        this.flashBoardWithModeColour(flagToggleActive.value);
      }
    }, 0);
  }

  flashBoardWithModeColour(isFlagMode) {
    this.clearModeFlash();
    const wrapper = this.board.mainCanvas.value?.parentElement;
    if (!wrapper) {
      return;
    }

    wrapper.classList.add(isFlagMode ? "mode-flash-flag" : "mode-flash-dig");
    this.modeFlashTimeout = setTimeout(() => {
      wrapper.classList.remove("mode-flash-flag", "mode-flash-dig");
      this.modeFlashTimeout = null;
    }, 100);
  }

  clearModeFlash() {
    clearTimeout(this.modeFlashTimeout);
    this.modeFlashTimeout = null;
    this.board.mainCanvas.value?.parentElement?.classList.remove(
      "mode-flash-flag",
      "mode-flash-dig"
    );
  }
}

export default BoardActions;
