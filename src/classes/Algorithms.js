import OrganisedPremiums from "src/classes/OrganisedPremiums.js";
import WomZini from "./WomZini";
import CONSTANTS from "src/includes/Constants";
import {
  laymine_solvable,
  cal_probability_onboard,
  isWasmAvailable,
} from "./RustWasm";

class Algorithms {
  constructor() {
    throw new Error(
      "Algorithms class only has static methods, and cannot be instantiated"
    );
  }

  static calcBasicZini(
    mines,
    is8Way,
    preprocessedData = false,
    initialRevealedStates = false,
    initialFlagStates = false,
    oneWayEnumeration = [false, false, false] //Enumeration order used when is8Way is false
  ) {
    //PreprocessedData is the result from Algorithms.getNumbersArrayAndOpeningLabelsAndPreprocessedOpenings(mines)
    //Which means that we don't have to run that function multiple times

    //Get various data structures which information about numbers and openings
    if (!preprocessedData) {
      preprocessedData =
        this.getNumbersArrayAndOpeningLabelsAndPreprocessedOpenings(mines);
    }

    const { numbersArray, openingLabels, preprocessedOpenings } =
      preprocessedData;

    const width = mines.length;
    const height = mines[0].length;

    //false for unrevealed, true for revealed
    let revealedStates;
    if (initialRevealedStates) {
      revealedStates = initialRevealedStates;
    } else {
      revealedStates = new Array(width)
        .fill(0)
        .map(() => new Array(height).fill(false));
    }

    //false for unflagged, true for flagged
    let flagStates;
    if (initialFlagStates) {
      flagStates = initialFlagStates;
    } else {
      flagStates = new Array(width)
        .fill(0)
        .map(() => new Array(height).fill(false));
    }

    //array of saved info for square about what the neighbours are
    const squareInfo = this.computeSquareInfo(
      mines,
      numbersArray,
      openingLabels
    );

    //store premiums of opening + chording each cell
    const premiums = new Array(width)
      .fill(0)
      .map(() => new Array(height).fill(null));

    for (let x = 0; x < width; x++) {
      for (let y = 0; y < height; y++) {
        if (mines[x][y]) {
          continue;
        }
        this.updatePremiumForCoord(
          x,
          y,
          squareInfo,
          flagStates,
          revealedStates,
          premiums,
          preprocessedOpenings
        );
      }
    }

    //Work out how many squares need to be revealed for it to be solved (will typically be width * height - mines, but could be different if calculating zini from current board state)
    let revealedSquaresToSolve = 0;
    for (let x = 0; x < width; x++) {
      for (let y = 0; y < height; y++) {
        if (!mines[x][y] && !revealedStates[x][y]) {
          revealedSquaresToSolve++;
        }
      }
    }

    //Set up is done, so now prepare to do zini iterations (find best cell, update premiums, repeat)
    let enumerationsOrders;
    if (is8Way) {
      enumerationsOrders = [
        [false, false, false],
        [true, false, false],
        [false, true, false],
        [true, true, false],
        [false, false, true],
        [true, false, true],
        [false, true, true],
        [true, true, true],
      ];
    } else {
      enumerationsOrders = [oneWayEnumeration];
    }

    let currentZiniValue = Infinity; //Set to the best zini we've found so far
    let currentClicksArray = null; //Set to the clicks array of the best zini solution we've found so far

    for (const enumeration of enumerationsOrders) {
      //Take copies of variable that track board state as they need to be re-initialised for each zini direction
      const thisEnumerationClicks = []; //Track clicks that get done by ZiNi
      const thisEnumerationFlagStates = this.fast2dArrayCopy(flagStates);
      const thisEnumerationRevealedStates =
        this.fast2dArrayCopy(revealedStates);
      const thisEnumerationPremiums = this.fast2dArrayCopy(premiums);
      let squaresSolvedThisRun = 0;

      const thisEnumerationOrganisedPremiums = new OrganisedPremiums(
        enumeration[0],
        enumeration[1],
        enumeration[2],
        width,
        height,
        true
      );

      //Initialise based on premiums
      for (let x = 0; x < width; x++) {
        for (let y = 0; y < height; y++) {
          if (mines[x][y]) {
            continue;
          }
          thisEnumerationOrganisedPremiums.lazyAddPremium(x, y, premiums[x][y]);
        }
      }
      thisEnumerationOrganisedPremiums.sortAfterLazyAdd();

      let needToDoNFClicks = false;
      while (squaresSolvedThisRun !== revealedSquaresToSolve) {
        let basicZiniStepResult = this.doBasicZiniStep(
          squareInfo,
          thisEnumerationFlagStates,
          thisEnumerationRevealedStates,
          thisEnumerationPremiums,
          preprocessedOpenings,
          thisEnumerationClicks,
          enumeration[0], //iterate x coord in diff order
          enumeration[1], //iterate y coord in diff order
          enumeration[2], //affects whether we iterate x or y first
          thisEnumerationOrganisedPremiums
        );
        squaresSolvedThisRun += basicZiniStepResult.newlyRevealed;

        if (basicZiniStepResult.onlyNFRemaining) {
          needToDoNFClicks = true;
          break;
        }
      }

      if (needToDoNFClicks) {
        this.nfClickEverythingForZini(
          squareInfo,
          thisEnumerationRevealedStates,
          preprocessedOpenings,
          thisEnumerationClicks
        );
      }

      if (thisEnumerationClicks.length < currentZiniValue) {
        currentZiniValue = thisEnumerationClicks.length;
        currentClicksArray = thisEnumerationClicks;
      }
    }

    return {
      total: currentZiniValue,
      clicks: currentClicksArray,
    };
  }

  static doBasicZiniStep(
    squareInfo,
    flagStates,
    revealedStates,
    premiums,
    preprocessedOpenings,
    clicks,
    xReverse, //If true, prefer the premium with higher x coord
    yReverse, //If true, prefer the premium with higher y coord
    xySwap, //If true, use y in outer loop instead of x,
    organisedPremiums = false //Optimised data structure for storing premiums and retrieving the highest one that is earliest in iteration order
  ) {
    const width = revealedStates.length;
    const height = revealedStates[0].length;
    let squaresRevealedDuringStep = 0;

    //Find move with highest premium
    let highestPremiumSoFar = -1; //Default to -1 as if all premiums negative we need to click a square
    let nfClick = null; //This is the first square in the enumeration, which we nf click if no chords are found
    let chordClick = null; //This is our candidate square for chording

    if (!organisedPremiums) {
      //Set up enumeration order
      const xStart = xReverse ? width - 1 : 0;
      const xEnd = xReverse ? 0 : width - 1;
      const yStart = yReverse ? height - 1 : 0;
      const yEnd = yReverse ? 0 : height - 1;
      const iStart = xySwap ? yStart : xStart;
      const iEnd = xySwap ? yEnd : xEnd;
      const jStart = xySwap ? xStart : yStart;
      const jEnd = xySwap ? xEnd : yEnd;
      const iReverse = xySwap ? yReverse : xReverse;
      const jReverse = xySwap ? xReverse : yReverse;

      for (
        let i = iStart;
        iReverse ? i >= 0 : i <= iEnd;
        iReverse ? i-- : i++
      ) {
        for (
          let j = jStart;
          jReverse ? j >= 0 : j <= jEnd;
          jReverse ? j-- : j++
        ) {
          const [x, y] = xySwap ? [j, i] : [i, j];
          const thisSquare = squareInfo[x][y];
          if (thisSquare.isMine) {
            continue;
          }
          if (nfClick === null && thisSquare.is3bv) {
            //First square enumerated over becomes nfClick
            if (!revealedStates[x][y]) {
              nfClick = { x, y };
            }
          }
          if (highestPremiumSoFar < premiums[x][y]) {
            highestPremiumSoFar = premiums[x][y];
            chordClick = { x, y };
          }
        }
      }
    } else {
      //Use organised premiums to quickly find the best premium

      const { x, y, premium } = organisedPremiums.getHighestPremium();
      chordClick = { x, y };
      highestPremiumSoFar = premium;
    }

    //We've found a good move, now do it and update things. The move will either be an nf click or a chord.
    if (organisedPremiums && highestPremiumSoFar <= -1) {
      //Exit early as everything left will be NF clicks
      return { newlyRevealed: 0, onlyNFRemaining: true };
    }

    //Track squares that will need premium update after doing the nf click or chord
    let squaresThatNeedPremiumUpdated = [];

    if (chordClick === null) {
      ///////////////////////////
      //DOING AN NF CLICK
      ///////////////////////////

      //No chord, try nf click
      if (nfClick === null) {
        throw new Error("No chords or NF clicks found?");
      }
      if (revealedStates[nfClick.x][nfClick.y]) {
        throw new Error("Square already revealed? Should never happen");
      }
      clicks.push({ type: "left", x: nfClick.x, y: nfClick.y });
      revealedStates[nfClick.x][nfClick.y] = true;
      squaresRevealedDuringStep++;

      //Update premiums of neighbour cells as they may go down if this is a 3bv cell
      for (let safeNeighbour of squareInfo[nfClick.x][nfClick.y]
        .safeNeighbours) {
        squaresThatNeedPremiumUpdated.push({
          x: safeNeighbour.x,
          y: safeNeighbour.y,
        });
      }

      //Also handle if this square is an opening. Both opening the squares and also requesting them to have premiums updated
      const labelIfOpening = squareInfo[nfClick.x][nfClick.y].labelIfOpening;
      if (labelIfOpening !== null) {
        const opening = preprocessedOpenings.get(labelIfOpening);
        for (let zero of opening.zeros) {
          if (!revealedStates[zero.x][zero.y]) {
            revealedStates[zero.x][zero.y] = true;
            squaresRevealedDuringStep++;
          }
          //below commented out as zero tiles always have a premium of -1
          //squaresThatNeedPremiumUpdated.push({ x: zero.x, y: zero.y });
        }
        for (let edge of opening.edges) {
          if (!revealedStates[edge.x][edge.y]) {
            revealedStates[edge.x][edge.y] = true;
            squaresRevealedDuringStep++;
          }
          squaresThatNeedPremiumUpdated.push({ x: edge.x, y: edge.y });
        }
      }
    } else {
      ///////////////////////////
      //DOING A CHORD
      ///////////////////////////
      const thisSquare = squareInfo[chordClick.x][chordClick.y];

      const unflaggedAdjacentMines = thisSquare.mineNeighbours.filter(
        (neighbour) => !flagStates[neighbour.x][neighbour.y]
      );

      //If we need to NF click first then we should do so
      if (!revealedStates[chordClick.x][chordClick.y]) {
        clicks.push({ type: "left", x: chordClick.x, y: chordClick.y });
        revealedStates[chordClick.x][chordClick.y] = true;
        squaresRevealedDuringStep++;
      }

      //Place flags
      for (let unflaggedMine of unflaggedAdjacentMines) {
        clicks.push({ type: "right", x: unflaggedMine.x, y: unflaggedMine.y });
        flagStates[unflaggedMine.x][unflaggedMine.y] = true;
      }

      //Do the click for the chord
      clicks.push({ type: "chord", x: chordClick.x, y: chordClick.y });

      //Expand unrevealed openings that it touches
      //(needs to be done before revealing neighbour cells, as we do some hacky stuff with
      //checking a single zero of the opening to see if the whole opening is a zero
      //and if this zero is a neighbour it would otherwise break stuff...)
      const adjacentUnrevealedOpenings = [...thisSquare.openingsTouched]
        .map((openingLabel) => preprocessedOpenings.get(openingLabel))
        .filter((opening) => {
          //Find a zero tile in the opening and check whether this is open or not
          const zeroBelongingToOpening = opening.zeros[0];
          return !revealedStates[zeroBelongingToOpening.x][
            zeroBelongingToOpening.y
          ];
        });

      for (let opening of adjacentUnrevealedOpenings) {
        //Reveal both the zeros and the edges of this opening, also update premiums for these
        //Note that we do not need to update premiums for squares that neighbour the opening edges
        //as opening edges are by definition not 3bv, so don't affect premiums
        for (let zero of opening.zeros) {
          if (!revealedStates[zero.x][zero.y]) {
            revealedStates[zero.x][zero.y] = true;
            squaresRevealedDuringStep++;
          }
          //below commented out as zero tiles always have a premium of -1
          //squaresThatNeedPremiumUpdated.push({ x: zero.x, y: zero.y });
        }
        for (let edge of opening.edges) {
          if (!revealedStates[edge.x][edge.y]) {
            revealedStates[edge.x][edge.y] = true;
            squaresRevealedDuringStep++;
          }
          squaresThatNeedPremiumUpdated.push({ x: edge.x, y: edge.y });
        }
      }

      //Open neighbour cells
      for (let safeNeighbour of thisSquare.safeNeighbours) {
        //Note - it may already be revealed, but easiest to set anyway rather than checking
        if (!revealedStates[safeNeighbour.x][safeNeighbour.y]) {
          revealedStates[safeNeighbour.x][safeNeighbour.y] = true;
          squaresRevealedDuringStep++;
        }
      }

      //5x5 block centred on the square we are chording should have premiums updated
      //Note that bounds check happens in the function for updating premiums, so we can be lazy :)
      for (let x = chordClick.x - 2; x <= chordClick.x + 2; x++) {
        for (let y = chordClick.y - 2; y <= chordClick.y + 2; y++) {
          squaresThatNeedPremiumUpdated.push({ x, y });
        }
      }
    }

    //Now update all the premiums for squares that need to be updated.

    //De-duplicate the list of squaresThatNeedPremiumUpdated as some may be included twice if part of an opening and a neighbour to where we clicked
    //https://stackoverflow.com/questions/2218999/how-to-remove-all-duplicates-from-an-array-of-objects
    squaresThatNeedPremiumUpdated = squaresThatNeedPremiumUpdated.filter(
      (square, index, self) =>
        index ===
        self.findIndex(
          (otherSquare) =>
            otherSquare.x === square.x && otherSquare.y === square.y
        )
    );

    //Update premiums
    for (let square of squaresThatNeedPremiumUpdated) {
      this.updatePremiumForCoord(
        square.x,
        square.y,
        squareInfo,
        flagStates,
        revealedStates,
        premiums,
        preprocessedOpenings,
        organisedPremiums //may be false in which case updatePremiumForCoord will ignore it
      );
    }

    return { newlyRevealed: squaresRevealedDuringStep, onlyNFRemaining: false };
  }

  static computeSquareInfo(mines, numbersArray, openingLabels) {
    const width = mines.length;
    const height = mines[0].length;

    //saved info for square about what the neighbours are
    const squareInfo = new Array(width).fill(0).map(() =>
      new Array(height).fill(0).map(() => {
        return {
          isMine: false,
          number: null, //Set later
          is3bv: null, //Set later. Note that this info can also be determined by whether this.number = 0 and this.openingsTouched.size = 0
          labelIfOpening: null, //Set later if this is a zero square. This gives the "identifier" of the opening this square is part of
          mineNeighbours: [],
          safeNeighbours: [],
          nonOpening3bvNeighbours: [], //i.e. single "protected" squares
          openingsTouched: new Set(), //These correspond to "3bv" that are openings. Values are the labels of the openings it touches
        };
      })
    );

    for (let x = 0; x < width; x++) {
      for (let y = 0; y < height; y++) {
        const thisSquare = squareInfo[x][y];

        //Is this square a mine
        if (mines[x][y]) {
          thisSquare.isMine = true;
          continue;
        }
        //What number is this square
        thisSquare.number = numbersArray[x][y];

        //Is the square 3bv
        if (openingLabels[x][y] === 0 || numbersArray[x][y] === 0) {
          thisSquare.is3bv = true;
        } else {
          thisSquare.is3bv = false;
        }

        if (numbersArray[x][y] === 0) {
          thisSquare.labelIfOpening = openingLabels[x][y];
        }

        //Gather info about the neighbours of this square
        for (let i = x - 1; i <= x + 1; i++) {
          for (let j = y - 1; j <= y + 1; j++) {
            if (i < 0 || i >= width || j < 0 || j >= height) {
              continue; //Neighbour Square outside board
            }
            if (i === x && j === y) {
              continue; //The square itself is not a neighbour
            }

            if (mines[i][j]) {
              thisSquare.mineNeighbours.push({ x: i, y: j });
              continue;
            } else {
              thisSquare.safeNeighbours.push({ x: i, y: j });
            }

            if (openingLabels[i][j] === 0) {
              //Neighbour cell is a protected square
              thisSquare.nonOpening3bvNeighbours.push({ x: i, y: j });
            } else if (
              typeof openingLabels[i][j] === "number" &&
              numbersArray[x][y] !== 0
            ) {
              //Neighbour cell belongs to the opening with label openingLabels[i][j]
              //Note that openingsTouched is a set since a square can have multiple neighbours belonging to the same opening
              //Also note that we don't track openings touched if the square itself is a zero as this messes up zini calc
              thisSquare.openingsTouched.add(openingLabels[i][j]);
            }
          }
        }
      }
    }

    return squareInfo;
  }

  static nfClickEverythingForZini(
    squareInfo,
    revealedStates,
    preprocessedOpenings,
    clicks
  ) {
    const width = revealedStates.length;
    const height = revealedStates[0].length;

    for (let x = 0; x < width; x++) {
      for (let y = 0; y < height; y++) {
        const thisSquare = squareInfo[x][y];
        if (thisSquare.isMine) {
          continue;
        }
        if (revealedStates[x][y]) {
          continue;
        }
        if (!thisSquare.is3bv) {
          continue;
        }
        //Square is an unrevealed 3bv, so do an nf click on it

        clicks.push({ type: "left", x: x, y: y });
        revealedStates[x][y] = true;

        //Open connected squares if this is an opening
        const labelIfOpening = squareInfo[x][y].labelIfOpening;
        if (labelIfOpening !== null) {
          const opening = preprocessedOpenings.get(labelIfOpening);
          for (let zero of opening.zeros) {
            revealedStates[zero.x][zero.y] = true;
          }
          for (let edge of opening.edges) {
            revealedStates[edge.x][edge.y] = true;
          }
        }
      }
    }
  }

  //preprocessedData is the result from Algorithms.getNumbersArrayAndOpeningLabelsAndPreprocessedOpenings(mines)
  //Which means that we don't have to run that function multiple times
  static calcEightWayZini(
    mines,
    preprocessedData = false,
    initialRevealedStates = false,
    initialFlagStates = false
  ) {
    //8-way zini
    const is8Way = true;

    return this.calcBasicZini(
      mines,
      is8Way,
      preprocessedData,
      initialRevealedStates,
      initialFlagStates
    );
  }

  static calcOneWayZini(mines, preprocessedData = false) {
    //1-way zini
    const is8Way = false;

    return this.calcBasicZini(mines, is8Way, preprocessedData);
  }

  //Greedy ZiNi is a single direction of 8-way ZiNi.
  //Ties are broken by lowest x (left column) first, then lowest y (top row)
  static calcGreedyZini(
    mines,
    preprocessedData = false,
    initialRevealedStates = false,
    initialFlagStates = false
  ) {
    const is8Way = false;
    const xReverse = false;
    const yReverse = false;
    const xySwap = true; //x in the outer loop, so lowest x is preferred first

    return this.calcBasicZini(
      mines,
      is8Way,
      preprocessedData,
      initialRevealedStates,
      initialFlagStates,
      [xReverse, yReverse, xySwap]
    );
  }

  //Human ZiNi differs from greedy ZiNi in two ways:
  // - All openings are clicked first
  // - Only revealed squares are considered for chording
  //If no revealed square has a non-negative premium, the first unrevealed 3bv square is clicked (and chorded if that is worthwhile)
  //Ties are broken by lowest x (left column) first, then lowest y (top row)
  static calcHumanZini(
    mines,
    preprocessedData = false,
    initialRevealedStates = false,
    initialFlagStates = false
  ) {
    if (!preprocessedData) {
      preprocessedData =
        this.getNumbersArrayAndOpeningLabelsAndPreprocessedOpenings(mines);
    }

    const { numbersArray, openingLabels, preprocessedOpenings } =
      preprocessedData;

    const width = mines.length;
    const height = mines[0].length;

    //false for unrevealed, true for revealed. Copied so that the caller's arrays are not changed
    const revealedStates = initialRevealedStates
      ? this.fast2dArrayCopy(initialRevealedStates)
      : new Array(width).fill(0).map(() => new Array(height).fill(false));

    //false for unflagged, true for flagged
    const flagStates = initialFlagStates
      ? this.fast2dArrayCopy(initialFlagStates)
      : new Array(width).fill(0).map(() => new Array(height).fill(false));

    const squareInfo = this.computeSquareInfo(
      mines,
      numbersArray,
      openingLabels
    );

    const premiums = new Array(width)
      .fill(0)
      .map(() => new Array(height).fill(null));

    let squaresToSolve = 0;
    for (let x = 0; x < width; x++) {
      for (let y = 0; y < height; y++) {
        if (mines[x][y]) {
          continue;
        }
        if (!revealedStates[x][y]) {
          squaresToSolve++;
        }
        this.updatePremiumForCoord(
          x,
          y,
          squareInfo,
          flagStates,
          revealedStates,
          premiums,
          preprocessedOpenings
        );
      }
    }

    const clicks = [];

    //Revealing or flagging a square can change the premium of itself and its neighbours
    const updatePremiumsAround = (x, y) => {
      for (let i = x - 1; i <= x + 1; i++) {
        for (let j = y - 1; j <= y + 1; j++) {
          //Bounds and mine checks are done inside updatePremiumForCoord
          this.updatePremiumForCoord(
            i,
            j,
            squareInfo,
            flagStates,
            revealedStates,
            premiums,
            preprocessedOpenings
          );
        }
      }
    };

    const revealSquare = (x, y) => {
      if (revealedStates[x][y]) {
        return;
      }
      revealedStates[x][y] = true;
      squaresToSolve--;
      updatePremiumsAround(x, y);
    };

    //Reveals a square, and the whole opening if the square is a zero
    const revealSquareOrOpening = (x, y) => {
      revealSquare(x, y);

      const labelIfOpening = squareInfo[x][y].labelIfOpening;
      if (labelIfOpening !== null) {
        const opening = preprocessedOpenings.get(labelIfOpening);
        for (const zero of opening.zeros) {
          revealSquare(zero.x, zero.y);
        }
        for (const edge of opening.edges) {
          revealSquare(edge.x, edge.y);
        }
      }
    };

    const leftClick = (x, y) => {
      clicks.push({ type: "left", x, y });
      revealSquareOrOpening(x, y);
    };

    const flagAndChord = (x, y) => {
      if (!revealedStates[x][y]) {
        leftClick(x, y);
      }

      for (const mine of squareInfo[x][y].mineNeighbours) {
        if (!flagStates[mine.x][mine.y]) {
          clicks.push({ type: "right", x: mine.x, y: mine.y });
          flagStates[mine.x][mine.y] = true;
          updatePremiumsAround(mine.x, mine.y);
        }
      }

      clicks.push({ type: "chord", x, y });
      for (const safeNeighbour of squareInfo[x][y].safeNeighbours) {
        if (!revealedStates[safeNeighbour.x][safeNeighbour.y]) {
          revealSquareOrOpening(safeNeighbour.x, safeNeighbour.y);
        }
      }
    };

    //Start by clicking every opening
    for (const opening of preprocessedOpenings.values()) {
      const zero = opening.zeros[0];
      if (!revealedStates[zero.x][zero.y]) {
        leftClick(zero.x, zero.y);
      }
    }

    while (squaresToSolve > 0) {
      //Find the revealed square with the highest non-negative premium
      let highestPremiumSoFar = -1;
      let chordSquare = null;
      for (let x = 0; x < width; x++) {
        for (let y = 0; y < height; y++) {
          if (squareInfo[x][y].isMine || !revealedStates[x][y]) {
            continue;
          }
          if (premiums[x][y] > highestPremiumSoFar) {
            highestPremiumSoFar = premiums[x][y];
            chordSquare = { x, y };
          }
        }
      }

      if (chordSquare !== null) {
        flagAndChord(chordSquare.x, chordSquare.y);
        continue;
      }

      //No revealed square is worth chording, so click the first unrevealed 3bv square
      let nfSquare = null;
      for (let x = 0; x < width && nfSquare === null; x++) {
        for (let y = 0; y < height; y++) {
          const thisSquare = squareInfo[x][y];
          if (!thisSquare.isMine && thisSquare.is3bv && !revealedStates[x][y]) {
            nfSquare = { x, y };
            break;
          }
        }
      }

      if (nfSquare === null) {
        throw new Error("No chords or NF clicks found for H ZiNi");
      }

      if (premiums[nfSquare.x][nfSquare.y] >= 0) {
        flagAndChord(nfSquare.x, nfSquare.y);
      } else {
        leftClick(nfSquare.x, nfSquare.y);
      }
    }

    return {
      total: clicks.length,
      clicks,
    };
  }

  static updatePremiumForCoord(
    x,
    y,
    squareInfo,
    flagStates,
    revealedStates,
    premiums,
    preprocessedOpenings,
    organisedPremiums = false
  ) {
    //https://minesweepergame.com/forum/viewtopic.php?t=70&sid=8bb9f4500da68f4ef4a8989e5a89b6a4
    /*
      1. calculate premium for each cell (open or closed) not containing a mine:
      premium= [adjacent 3bv] - [adjacent unflagged mines] - 1_[if cell is closed] - 1
      determine the benifit of performing a double click over a left click.
      '1' represents the double click assuming 1.5 technique

      2. find the (top-left most) cell with the highest premium
      a. if premium non-negative perform solve:
      ZiNi=ZiNi+[adjacent unflagged mines] +1
      a premium of 0 might add evenually benificial flags, which still means a benifit over a left click
      b. if premium is negative open top left most cell (note by llama - top-left-most cell THAT IS 3BV)
      ZiNi=ZiNi+1
      top-left-most to be unambigous

      3. if closed cells remain start from 1.
    */
    const width = revealedStates.length;
    const height = revealedStates[0].length;
    if (x < 0 || x >= width || y < 0 || y >= height) {
      //Exit early as square is outside board
      return;
    }

    const thisSquare = squareInfo[x][y];
    if (thisSquare.isMine) {
      //Exit early if this square is a mine as it makes no sense to do premiums for this
      return;
    }
    if (thisSquare.number === 0) {
      //Never makes sense to chord zeros, this will always waste a click
      //Note - we don't update this in organisedPremiums since the premium will always be -1
      premiums[x][y] = -1;
      return;
    }

    let adjacentUnrevealedNonOpening3bv = 0;
    for (let neighbour of thisSquare.nonOpening3bvNeighbours) {
      if (!revealedStates[neighbour.x][neighbour.y]) {
        adjacentUnrevealedNonOpening3bv++;
      }
    }

    let adjacentUnrevealedOpenings = 0;
    for (let op of thisSquare.openingsTouched) {
      const zeroBelongingToOpening = preprocessedOpenings.get(op).zeros[0];

      if (!revealedStates[zeroBelongingToOpening.x][zeroBelongingToOpening.y]) {
        adjacentUnrevealedOpenings++;
      }
    }

    let unflaggedAdjacentMines = 0;
    for (let neighbour of thisSquare.mineNeighbours) {
      if (!flagStates[neighbour.x][neighbour.y]) {
        unflaggedAdjacentMines++;
      }
    }

    const bbbvOpenedWithChord =
      adjacentUnrevealedNonOpening3bv + adjacentUnrevealedOpenings;

    //Note - the original forum post for zini has premium = [adjacent 3bv] - [adjacent unflagged mines] - 1_[if cell is closed] - 1
    //I believe this is either wrong or misleading. Since we have a term "- 1_[if cell is closed]". Since we are still tied for clicks saved if the cell needs to be revealed first, with the only exception being if the cell we are click on is not 3bv.
    let penaltyForFirstClick = 0;
    if (!thisSquare.is3bv && !revealedStates[x][y]) {
      penaltyForFirstClick = 1;
    }

    const clicksSaved =
      bbbvOpenedWithChord - unflaggedAdjacentMines - 1 - penaltyForFirstClick;

    if (organisedPremiums) {
      //Also save premium to organised premiums assuming it is available
      organisedPremiums.updatePremium(x, y, premiums[x][y], clicksSaved);
    }
    premiums[x][y] = clicksSaved;
  }

  //Returns an object with three structures
  //Numbers array gives the numbers of each cell.
  //OpeningLabels tracks which squares are part of the same openings or on opening edges.
  //Preprocessed openings tracks which squares are the edge and inside of openings
  static getNumbersArrayAndOpeningLabelsAndPreprocessedOpenings(mines) {
    const width = mines.length;
    const height = mines[0].length;

    const numbersArray = new Array(width)
      .fill(0)
      .map(() => new Array(height).fill(0));

    //Populate which numbers squares have. Slightly more efficient to loop over and find mines and increment neighbours since mines are usually rare
    for (let x = 0; x < width; x++) {
      for (let y = 0; y < height; y++) {
        if (!mines[x][y]) {
          continue;
        }
        numbersArray[x][y] = "x";
        for (let i = x - 1; i <= x + 1; i++) {
          for (let j = y - 1; j <= y + 1; j++) {
            if (mines[i]?.[j] === false) {
              numbersArray[i][j]++;
            }
          }
        }
      }
    }
    //Generate grid with labelled openings. Like
    /*
      11+00x
      1++x++
      1+x0+2

      In this grid, 1's are part of the first opening, 2's are part of the 2nd opening.
      0s are not part of any opening, +'s are on the edge of an opening, x's are mines.
    */
    let openingLabels = new Array(width)
      .fill(0)
      .map(() => new Array(height).fill(0));

    let nextOpeningLabel = 0;

    //At same time also populate preprocessedOpenings

    //Initialise map for preprocessedOpenings
    /*
      It has the below form:
      opening label number
       =>
      {
        zeros: [], //Which coords in this opening have zeros
        edges: [], //Which coords are on the edge of this opening
      }
    */
    const preprocessedOpenings = new Map();

    for (let x = 0; x < width; x++) {
      for (let y = 0; y < height; y++) {
        if (mines[x][y]) {
          openingLabels[x][y] = "x";
          continue;
        }

        if (numbersArray[x][y] === 0 && openingLabels[x][y] === 0) {
          nextOpeningLabel++;
          let thisOpening = {
            zeros: [], //Which coords in this opening have zeros
            edges: [], //Which coords are on the edge of this opening
          };
          preprocessedOpenings.set(nextOpeningLabel, thisOpening);
          this.floodOpeningForProcessing(
            x,
            y,
            openingLabels,
            numbersArray,
            preprocessedOpenings,
            nextOpeningLabel
          );
        }
      }
    }

    return {
      numbersArray,
      openingLabels,
      preprocessedOpenings,
    };
  }

  static floodOpeningForProcessing(
    x,
    y,
    openingLabels,
    numbersArray,
    preprocessedOpenings,
    newLabel
  ) {
    if (openingLabels[x]?.[y] === undefined) {
      throw new Error("Square is outside the board");
    }

    if (openingLabels[x][y] !== 0) {
      throw new Error("Square has already been labelled");
    }

    const queueX = [x];
    const queueY = [y];
    let queueIndex = 0;

    const preprocessedOpening = preprocessedOpenings.get(newLabel);

    while (queueIndex < queueX.length) {
      const currentX = queueX[queueIndex];
      const currentY = queueY[queueIndex];
      queueIndex++;

      if (openingLabels[currentX]?.[currentY] === undefined) {
        //Square outside board
        continue;
      }

      if (openingLabels[currentX][currentY] === newLabel) {
        //Square has already been included in this opening
        continue;
      }

      if (numbersArray[currentX][currentY] !== 0) {
        openingLabels[currentX][currentY] = "+";

        //Add to edges of the opening provided it hasn't already been included
        if (
          !preprocessedOpening.edges.some(
            (edgeSquare) =>
              edgeSquare.x === currentX && edgeSquare.y === currentY
          )
        ) {
          preprocessedOpening.edges.push({
            x: currentX,
            y: currentY,
          });
        }

        continue;
      }

      //Zero square
      openingLabels[currentX][currentY] = newLabel;
      preprocessedOpening.zeros.push({
        x: currentX,
        y: currentY,
      });

      queueX.push(
        currentX - 1,
        currentX - 1,
        currentX - 1,
        currentX,
        currentX,
        currentX + 1,
        currentX + 1,
        currentX + 1
      );

      queueY.push(
        currentY - 1,
        currentY,
        currentY + 1,
        currentY - 1,
        currentY + 1,
        currentY - 1,
        currentY,
        currentY + 1
      );
    }
  }

  //Naive guess at whether DOMS would hit its default max states (2 million), based on the minimum dimension and 3bv density
  static isLikelyTooLargeForDoms(mines, bbbv = Algorithms.calc3bv(mines)) {
    const width = mines.length;
    const height = mines[0].length;
    const minimumDimension = Math.min(width, height);
    const bbbvDensity = bbbv / (width * height);

    return (
      (minimumDimension >= 22 && bbbvDensity >= 0.3) ||
      (minimumDimension >= 25 && bbbvDensity >= 0.27) ||
      (minimumDimension >= 27 && bbbvDensity >= 0.2) ||
      minimumDimension >= 30
    );
  }

  static calc3bv(mines, tilesArray = false, preprocessedData = false) {
    // Basic idea = generate grid of numbers
    // Do flood fill with the zeros - this will label openings and find which squares touch which openings
    // Maybe can reuse openings in zini calc? (Or not needed?)

    const width = mines.length;
    const height = mines[0].length;

    let openingLabels;
    if (preprocessedData) {
      openingLabels = preprocessedData.openingLabels;
    } else {
      openingLabels =
        this.getNumbersArrayAndOpeningLabelsAndPreprocessedOpenings(
          mines
        ).openingLabels;
    }

    //Find total number of openings. Each opening is labeled with a non-zero number, so we count up the number of unique opening labels
    const totalNumberOfOpenings = new Set(
      openingLabels.flat().filter((el) => typeof el === "number" && el !== 0)
    ).size;

    const totalNumberOfProtectedSquares = openingLabels
      .flat()
      .filter((el) => el === 0).length;

    let bbbv = totalNumberOfOpenings + totalNumberOfProtectedSquares;

    let solved3bv = 0;

    //Only calculate solved 3bv if we have the array of revealed numbers
    if (tilesArray) {
      //Calculate solved 3bv for when it's a lost game
      //Scuffed as this includes openings that have not been fully opened
      //and tiles that were solved from blasted chord

      let solvedProtectedSquares = 0;
      let solvedOpenings = new Set();
      //^ Add openings to this set if there is a cell of them opened
      //Slightly scuffed since this also captures partially opened openings
      //But not worth the effort of trying to catch these

      for (let x = 0; x < width; x++) {
        for (let y = 0; y < height; y++) {
          if (typeof tilesArray[x][y].state !== "number") {
            //Tile has not been opened, so don't include in solved 3bv
            continue;
          }
          if (openingLabels[x][y] === 0) {
            solvedProtectedSquares++;
          } else if (typeof openingLabels[x][y] === "number") {
            solvedOpenings.add(openingLabels[x][y]); //Add the opening to the set as we've seen a zero tile from it
          }
        }
      }

      solved3bv = solvedProtectedSquares + solvedOpenings.size;
    }

    return {
      bbbv,
      solved3bv,
    };
  }

  static fast2dArrayCopy(toBeCopied) {
    //shallow copy for 2d arrays
    return toBeCopied.map((arr) => arr.slice());
  }

  static fisherYatesArrayShuffle(arr, rng = false) {
    //https://stackoverflow.com/questions/59810241/how-to-fisher-yates-shuffle-a-javascript-array
    if (!rng) {
      rng = Math.random;
    }

    var i = arr.length,
      j,
      temp;
    while (--i > 0) {
      j = Math.floor(rng() * (i + 1));
      temp = arr[j];
      arr[j] = arr[i];
      arr[i] = temp;
    }
  }

  static basicShuffle(
    width,
    height,
    mineCount,
    safeCoord = null,
    isOpening = false
  ) {
    let knownSafes = [];
    if (safeCoord) {
      knownSafes.push({ x: safeCoord.x, y: safeCoord.y });
      if (isOpening) {
        for (let x = safeCoord.x - 1; x <= safeCoord.x + 1; x++) {
          for (let y = safeCoord.y - 1; y <= safeCoord.y + 1; y++) {
            if (x === safeCoord.x && y === safeCoord.y) {
              continue;
            }
            if (x >= 0 && x <= width - 1 && y >= 0 && y <= height - 1) {
              knownSafes.push({ x, y });
            }
          }
        }
      }
    }

    if (width * height - knownSafes.length < mineCount) {
      if (width * height - 1 >= mineCount) {
        knownSafes = [{ x: safeCoord.x, y: safeCoord.y }]; //Board too dense, so try remove condition about opening start
      } else {
        throw new Error(`Cannot generate ${width}x${height}/${mineCount}`);
      }
    }

    const flatMinesWithoutKnownSafes = new Array(
      width * height - knownSafes.length
    ).fill(false);

    for (let i = 0; i < mineCount; i++) {
      flatMinesWithoutKnownSafes[i] = true;
    }
    this.fisherYatesArrayShuffle(flatMinesWithoutKnownSafes);

    //Generate width x height 2D array
    const minesArray = new Array(width)
      .fill(0)
      .map(() => new Array(height).fill(false));

    let flatIndex = 0;
    for (let x = 0; x < width; x++) {
      for (let y = 0; y < height; y++) {
        if (knownSafes.some((square) => square.x === x && square.y === y)) {
          continue; //False/safe by default as that's how we initialised
        }
        minesArray[x][y] = flatMinesWithoutKnownSafes[flatIndex];
        flatIndex++;
      }
    }

    return minesArray;
  }

  static ngShuffle(
    width,
    height,
    mineCount,
    safeCoord, //For now assume this is provided
    maxAttempts
  ) {
    if (!isWasmAvailable()) {
      //No-guess generation relies on wasm so exit early (defensive)
      return false;
    }

    let boardSolvable = laymine_solvable(
      width,
      height,
      mineCount,
      safeCoord.x,
      safeCoord.y,
      maxAttempts
    );

    if (boardSolvable[1] === false) {
      //Failed to generate board, return false so we can show a message for this
      return false;
    }

    //Generate width x height 2D array
    const minesArray = new Array(width)
      .fill(0)
      .map(() => new Array(height).fill(false));

    //transpose and convert board data into mines array
    for (let x = 0; x < width; x++) {
      for (let y = 0; y < height; y++) {
        minesArray[x][y] = boardSolvable[0][x][y] === -1;
      }
    }

    return minesArray;
  }

  static effBoardShuffle(
    width,
    height,
    mineCount,
    firstClick,
    targetEff,
    timeoutSeconds //How many seconds we have to generate the board
  ) {
    const startTime = performance.now();

    let minesArray = false;

    let attempts = 0;
    let passedFirstCheck = 0;

    while (!minesArray) {
      if (performance.now() - startTime > timeoutSeconds * 1000) {
        //console.log(`effBoardShuffle had ${attempts}`);
        return false; //Failed to generate a board in time
      }

      let candidateMinesArray = this.basicShuffle(
        width,
        height,
        mineCount,
        firstClick,
        true //First click is an opening
      );

      //Needed for performance as this is used by both 3bv and zini, but is expensive to calculate
      let preprocessedData =
        this.getNumbersArrayAndOpeningLabelsAndPreprocessedOpenings(
          candidateMinesArray
        );

      const bbbv = this.calc3bv(
        candidateMinesArray,
        false,
        preprocessedData
      ).bbbv;

      const oneWayZini = this.calcBasicZini(
        candidateMinesArray,
        false, //one-way
        preprocessedData
      ).total;

      //If saving 1.15x as many clicks as one-way zini (plus 2 more) would exceed the goal then investigate further (by checking 8-way zini)

      let oldCheck =
        bbbv / (bbbv - (bbbv - oneWayZini) * 1.15 - 2) >= targetEff / 100;

      let newCheck =
        bbbv /
          (oneWayZini -
            this.get99thPercentileSubzini(
              width,
              height,
              mineCount,
              bbbv,
              oneWayZini
            )) >=
        targetEff / 100;

      if (oldCheck) {
        passedFirstCheck++;

        const eightWayZini = this.calcBasicZini(
          candidateMinesArray,
          true, //eight-way
          preprocessedData
        ).total;

        if (bbbv / eightWayZini >= targetEff / 100) {
          //Successfully found a board with at least min eff
          minesArray = candidateMinesArray;
        }
      }

      attempts++;
    }

    /*console.log(
      `effBoardShuffle had ${attempts} attempts. ${passedFirstCheck} passed first check`
    );*/

    return minesArray;
  }

  /*
    Does the same steps as effBoardShuffle,
    but times how long it takes to run a certain number of iterations,
    rather than actually finding a board
  */
  static effBoardShuffleBenchmarkRun(
    width,
    height,
    mineCount,
    firstClick,
    targetEff,
    iterations //How many iterations we should time
  ) {
    const startTime = performance.now();

    for (let i = 0; i < iterations; i++) {
      let candidateMinesArray = this.basicShuffle(
        width,
        height,
        mineCount,
        firstClick,
        true //First click is an opening
      );

      //Needed for performance as this is used by both 3bv and zini, but is expensive to calculate
      let preprocessedData =
        this.getNumbersArrayAndOpeningLabelsAndPreprocessedOpenings(
          candidateMinesArray
        );

      const bbbv = this.calc3bv(
        candidateMinesArray,
        false,
        preprocessedData
      ).bbbv;

      const oneWayZini = this.calcBasicZini(
        candidateMinesArray,
        false, //one-way
        preprocessedData
      ).total;

      //Same checks as effBoardShuffle

      let oldCheck =
        bbbv / (bbbv - (bbbv - oneWayZini) * 1.15 - 2) >= targetEff / 100;

      let newCheck =
        bbbv /
          (oneWayZini -
            this.get99thPercentileSubzini(
              width,
              height,
              mineCount,
              bbbv,
              oneWayZini
            )) >=
        targetEff / 100;

      if (oldCheck) {
        //Keep the same as effBoardShuffle, so we still need to only run 8way after passing the first check
        const eightWayZini = this.calcBasicZini(
          candidateMinesArray,
          true, //eight-way
          preprocessedData
        ).total;
      }
    }

    const endTime = performance.now();

    const totalTime = (endTime - startTime) / 1000; //in seconds
    return totalTime;
  }

  static get99thPercentileSubzini(width, height, mineCount, bbbv, oneWayZini) {
    //For "normal" boards, this is based on data from bulkrun2, otherwise it's a guess

    const boardKey = `${width}-${height}-${mineCount}`;

    let boundaryPoints = null;

    switch (boardKey) {
      case "9-9-10": //beginner
        boundaryPoints = [5, 9, 14, 25, 40, Infinity];
        // /* Old cutoffs - missed some 200s */ boundaryPoints = [7, 16, 31, 40, Infinity];
        /*
          The way to intepret the above is
          0-7 3bv => 0 subzini 99% likely
          8-16 3bv => 1 subzini 99% likely
          17-31 3bv => 2 subzini 99% likely
          31-40 3bv => 3 subzini 99% likely
          41 up 3bv => 4 subzini 99% likely
        */
        break;
      case "16-16-40": //intermediate
        boundaryPoints = [0, 0, 0, 33, 70, 90, 100, 110, 120, Infinity]; //shifted over from previous cutoffs
        // /* old cutoffs, some missed 170s */ boundaryPoints = [0, 0, 33, 70, 90, 100, 110, 120, Infinity];
        /*
          The way to intepret the above is
          0-33 3bv => 2 subzini 99% likely
          34-70 3bv => 3 subzini 99% likely
          71-90 3bv => 4 subzini 99% likely
          91-100 3bv => 5 subzini 99% likely
          101-110 3bv => 6 subzini 99% likely
          111-120 3bv => 7 subzini 99% likely
          121 up 3bv => 8 subzini 99% likely
        */
        break;
      case "30-16-99": //expert
        boundaryPoints = [
          0,
          0,
          0,
          0,
          0,
          0,
          0,
          170,
          200,
          216,
          222,
          227,
          230,
          235,
          Infinity,
        ]; //shifted twice from old
        // /* old cutoffs, some missed on 150 */ boundaryPoints = [0, 0, 0, 0, 0, 170, 200, 216, 222, 227, 230, 235, Infinity];
        /*
          The way to intepret the above is
          0-170 3bv => 5 subzini 99% likely
          171-200 3bv => 6 subzini 99% likely
          201-216 3bv => 7 subzini 99% likely
          217-222 3bv => 8 subzini 99% likely
          223-227 3bv => 9 subzini 99% likely
          228-230 3bv => 10 subzini 99% likely
          231-235 3bv => 11 subzini 99% likely
          236 up 3bv => 12 subzini 99% likely
        */
        break;
      default:
        boundaryPoints = null;
    }

    if (boundaryPoints) {
      let subzini99th = 0;

      for (let i = 0; i < boundaryPoints.length; i++) {
        if (bbbv <= boundaryPoints[i]) {
          subzini99th = i;
          break;
        }
      }

      return subzini99th;
    } else {
      //Non standard board size, fall back to assuming subzini is likely within 15% + 2 of click save
      return (bbbv - oneWayZini) * 0.15 + 2;
    }
  }

  static getRandomZeroCell(minesArray) {
    //Finds a random zero cell on board to click
    //Inefficient, but only runs when we've found a good board, which isn't that often

    let numbersArray =
      this.getNumbersArrayAndOpeningLabelsAndPreprocessedOpenings(
        minesArray
      ).numbersArray;

    let width = minesArray.length;
    let height = minesArray[0].length;

    let zeros = [];

    for (let x = 0; x < width; x++) {
      for (let y = 0; y < height; y++) {
        if (numbersArray[x][y] === 0) {
          zeros.push({ x, y });
        }
      }
    }

    if (zeros.length === 0) {
      //board has no zeros, so instead choose a random non-mine
      while (true) {
        //inefficient, but most boards will have zeros
        let x = Math.floor(Math.random() * width);
        let y = Math.floor(Math.random() * height);
        if (!minesArray[x][y]) {
          return { x, y };
        }
      }
    }

    return zeros[Math.floor(Math.random() * zeros.length)];
  }

  //Note - wom zini has a off-by-one error with handling premiums for opening edges
  static calcWomZiniAndHZini(
    mines,
    applyOpeningEdgeCorrection = false,
    disableHziniOverride = false
  ) {
    const preprocessedData =
      this.getNumbersArrayAndOpeningLabelsAndPreprocessedOpenings(mines);

    //Object with 1d arrays in correct form to input into WoM zini alg
    let womBoardData = WomZini.createWomBoardDataObject(
      mines,
      preprocessedData,
      applyOpeningEdgeCorrection
    );
    const width = mines.length;
    const height = mines[0].length;
    const minesNumber = mines.flat().filter((val) => val).length;

    let { total: zini, clicks: ziniClicks } = WomZini.c215(
      false,
      womBoardData,
      width,
      height,
      minesNumber
    );
    let { total: hzini, clicks: hziniClicks } = WomZini.c215(
      true,
      womBoardData,
      width,
      height,
      minesNumber
    );

    /*
    let ziniOut = '';
    for (let move of ziniClicks) {
      ziniOut += `${move.type} x: ${move.x + 1} y: ${move.y + 1}` + '\n';
    }

    console.log(ziniOut)
    */

    //console.log(`zini is ${zini}`)
    //console.log('zini clicks below');
    //console.log(ziniClicks)
    //console.log(`hzini is ${hzini}`)
    //console.log('hzini clicks below');
    //console.log(hziniClicks)

    if (zini > hzini && !disableHziniOverride) {
      //console.log('reducing zini to be equal to hzini');
      zini = hzini;
      ziniClicks = structuredClone(hziniClicks);
    }

    return {
      womZini: {
        total: zini,
        clicks: ziniClicks,
      },
      womHzini: {
        total: hzini,
        clicks: hziniClicks,
      },
    };
  }

  static reorderZiniClicks(clicks, mines) {
    clicks = structuredClone(clicks); //Just to prevent issues with changing references

    const width = mines.length;
    const height = mines[0].length;

    const { numbersArray, openingLabels, preprocessedOpenings } =
      this.getNumbersArrayAndOpeningLabelsAndPreprocessedOpenings(mines);

    let clickGroupings = {
      opening: [],
      setupClick: [],
      flags: [],
      chords: [],
      cleanup: [],
    };

    for (let click of clicks) {
      if (click.type === "left") {
        //Check if this is opening an opening
        if (numbersArray[click.x][click.y] === 0) {
          clickGroupings.opening.push(click);
          continue;
        }

        //Check if this is clicking on the edge of an opening, and if so then shift it
        let neighbourZero = null;
        for (let i = click.x - 1; i <= click.x + 1; i++) {
          let breakOuter = false;
          for (let j = click.y - 1; j <= click.y + 1; j++) {
            if (i < 0 || i >= width || j < 0 || j >= height) {
              continue;
            }
            if (numbersArray[i][j] === 0) {
              neighbourZero = { x: i, y: j };
              breakOuter = true;
              break;
            }
          }

          if (breakOuter) {
            break;
          }
        }

        //If the left click is next to an opening, we instead click on the opening
        if (neighbourZero) {
          click.x = neighbourZero.x;
          click.y = neighbourZero.y;
          clickGroupings.opening.push(click);
          continue;
        }

        let isChordedLater = clicks.some(
          (otherClick) =>
            otherClick.type === "chord" &&
            otherClick.x === click.x &&
            otherClick.y === click.y
        );

        if (isChordedLater) {
          clickGroupings.setupClick.push(click);
          continue;
        } else {
          clickGroupings.cleanup.push(click);
          continue;
        }
      }

      if (click.type === "right") {
        clickGroupings.flags.push(click);
        continue; //Not needed, defensive incase we add more groupings
      }

      if (click.type === "chord") {
        clickGroupings.chords.push(click);
        continue; //Not needed, defensive incase we add more groupings
      }
    }

    //Combine the clicks into a new array with all the different groupings
    clicks = [
      ...clickGroupings.opening,
      ...clickGroupings.setupClick,
      ...clickGroupings.flags,
      ...clickGroupings.chords,
      ...clickGroupings.cleanup,
    ];

    return clicks;
  }

  static getPttaMinesString(mines) {
    const width = mines.length;
    const height = mines[0].length;

    let result = "";

    const totalNumberOfSquares = width * height;
    for (var i = 0; i < totalNumberOfSquares; i += 5) {
      var tempN = 0;
      for (var j = i; j < i + 5; j++) {
        if (j >= totalNumberOfSquares) {
          tempN *= 2;
        } else if (mines[j % width][Math.floor(j / width)] === false) {
          tempN *= 2;
        } else {
          tempN *= 2;
          tempN++;
        }
      }
      result += tempN.toString(32);
    }
    return result;
  }

  static getPttaDimensionString(mines) {
    const width = mines.length;
    const height = mines[0].length;

    let boardDimensions;

    if (width === 9 && height === 9) {
      boardDimensions = "1";
    } else if (width === 16 && height === 16) {
      boardDimensions = "2";
    } else if (width === 30 && height === 16) {
      boardDimensions = "3";
    } else {
      let maxLength = width.toString().length;
      boardDimensions =
        width.toString() + height.toString().padStart(maxLength, "0");
    }

    return boardDimensions;
  }

  static decodeMinesBitmap(s, width, height) {
    const grid = new Array(width)
      .fill(0)
      .map(() => new Array(height).fill(false));

    for (let i = 0; i < width * height; i += 5) {
      let tempN = parseInt(s.charAt(i / 5), 32);

      if (isNaN(tempN)) continue;

      for (let j = i + 4; j >= i; j--) {
        if (j < width * height && (tempN & 1) === 1) {
          grid[j % width][Math.floor(j / width)] = true;
        }
        tempN >>= 1;
      }
    }

    return grid;
  }

  static encodeStartMarks(start) {
    //Returns "" if nothing is marked. First char picks the format: l = bit-packed index list, m = bitmap as in the m param
    const width = start.length;
    const height = start[0].length;
    const indices = [];
    for (let x = 0; x < width; x++) {
      for (let y = 0; y < height; y++) {
        if (start[x][y]) {
          indices.push(x * height + y);
        }
      }
    }
    if (indices.length === 0) {
      return "";
    }

    const bitsForOrder = Math.max(1, Math.ceil(Math.log2(width * height)));
    const bitPacker = new BitPacker();
    bitPacker.writeBits(indices.length, 14); //Boards are at most 100x100 = 10000 tiles
    indices.forEach((index) => bitPacker.writeBits(index, bitsForOrder));
    const listString =
      "l" +
      btoa(String.fromCharCode(...bitPacker.getBytes()))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");

    const bitmapString = "m" + Algorithms.getPttaMinesString(start);

    return listString.length <= bitmapString.length ? listString : bitmapString;
  }

  static decodeStartMarks(encoded, width, height) {
    //Returns a width x height boolean grid, or false if invalid
    try {
      const format = encoded.charAt(0);
      const body = encoded.substring(1);

      if (format === "m" && /^[a-zA-Z0-9]+$/.test(body)) {
        return Algorithms.decodeMinesBitmap(body, width, height);
      }

      if (format === "l" && /^[A-Za-z0-9_-]+$/.test(body)) {
        const padded = body + "===".slice((body.length + 3) % 4);
        const binaryStr = atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
        const bytes = Uint8Array.from(binaryStr, (c) => c.charCodeAt(0));
        const bitUnpacker = new BitUnpacker(bytes);
        const bitsForOrder = Math.max(1, Math.ceil(Math.log2(width * height)));
        const count = bitUnpacker.readBits(14);
        if (count * bitsForOrder + 14 > bytes.length * 8) {
          return false;
        }

        const grid = new Array(width)
          .fill(0)
          .map(() => new Array(height).fill(false));
        for (let i = 0; i < count; i++) {
          const order = bitUnpacker.readBits(bitsForOrder);
          if (order >= width * height) {
            return false;
          }
          grid[Math.floor(order / height)][order % height] = true;
        }
        return grid;
      }
    } catch {
      //fall through
    }
    return false;
  }

  static resolveStartMarks(startMarks, mines) {
    //Marked mines become flags, marked safe squares become digs
    const digs = [];
    const flags = [];
    for (let x = 0; x < startMarks.length; x++) {
      for (let y = 0; y < startMarks[0].length; y++) {
        if (!startMarks[x][y]) {
          continue;
        }
        if (mines[x][y]) {
          flags.push({ x, y });
        } else {
          digs.push({ x, y });
        }
      }
    }
    return { digs, flags };
  }

  static expandMultiOpen(click, mines) {
    //Converts a multi_open special click into the plain left/right clicks that are equivalent
    const { numbersArray, openingLabels, preprocessedOpenings } =
      this.getNumbersArrayAndOpeningLabelsAndPreprocessedOpenings(mines);

    const revealed = new Array(mines.length)
      .fill(0)
      .map(() => new Array(mines[0].length).fill(false));
    const flagged = new Array(mines.length)
      .fill(0)
      .map(() => new Array(mines[0].length).fill(false));

    const expanded = [];
    const makeClick = (type, x, y) => ({
      type,
      x,
      y,
      xRaw: x + 0.5,
      yRaw: y + 0.5,
      time: click.time,
    });

    //Digs on zeros go first so that digs they reveal are dropped, as they would be redundant clicks.
    //A dig on an opening's edge doesn't expand it, so it only counts as redundant if a zero dig reveals it.
    const zeroDigs = click.data.digs.filter(
      (dig) => numbersArray[dig.x][dig.y] === 0
    );
    const nonZeroDigs = click.data.digs.filter(
      (dig) => numbersArray[dig.x][dig.y] !== 0
    );
    for (const dig of [...zeroDigs, ...nonZeroDigs]) {
      if (revealed[dig.x][dig.y]) {
        continue;
      }
      revealed[dig.x][dig.y] = true;
      expanded.push(makeClick("left", dig.x, dig.y));

      if (numbersArray[dig.x][dig.y] === 0) {
        const opening = preprocessedOpenings.get(openingLabels[dig.x][dig.y]);
        for (const zero of opening.zeros) {
          revealed[zero.x][zero.y] = true;
        }
        for (const edge of opening.edges) {
          revealed[edge.x][edge.y] = true;
        }
      }
    }

    //Duplicate flags shouldn't occur, but would be a wasted click if they did
    for (const flag of click.data.flags) {
      if (flagged[flag.x][flag.y]) {
        continue;
      }
      flagged[flag.x][flag.y] = true;
      expanded.push(makeClick("right", flag.x, flag.y));
    }

    return expanded;
  }

  static encodeClicks(clicks, boardWidth, boardHeight) {
    const bitPacker = new BitPacker();

    const clickTypeMap = { left: 0, right: 1, chord: 2 };
    const bitsForOrder = Math.ceil(Math.log2(boardWidth * boardHeight));

    clicks.forEach((click) => {
      const typeBits = clickTypeMap[click.type];
      const order = click.x * boardHeight + click.y;
      bitPacker.writeBits(typeBits, 2);
      bitPacker.writeBits(order, bitsForOrder);
    });

    // Add end marker
    bitPacker.writeBits(3, 2); // typeBits = 3, this is allowed since 3 isn't used in clickTypeMap

    let bytes = bitPacker.getBytes();

    //convert bytes to string
    let binaryStr = String.fromCharCode(...bytes);

    //base64 url-safe encode
    return btoa(binaryStr)
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  }

  static decodeClicks(encoded, boardWidth, boardHeight) {
    try {
      // Restore base64 padding
      const padded = encoded + "===".slice((encoded.length + 3) % 4);
      const base64 = padded.replace(/-/g, "+").replace(/_/g, "/");
      const binaryStr = atob(base64);

      const bytes = Uint8Array.from(binaryStr, (c) => c.charCodeAt(0));

      const bitUnpacker = new BitUnpacker(bytes);

      const clickTypeMap = { 0: "left", 1: "right", 2: "chord" };
      const bitsForOrder = Math.ceil(Math.log2(boardWidth * boardHeight));

      const clicks = [];

      while (bitUnpacker.bitPos + 2 < bytes.length * 8) {
        const typeBits = bitUnpacker.readBits(2);
        if (typeBits === 3) break; // hit end marker

        const order = bitUnpacker.readBits(bitsForOrder);
        const x = Math.floor(order / boardHeight);
        const y = order % boardHeight;

        if (x >= boardWidth || y >= boardHeight) return false;

        clicks.push({ type: clickTypeMap[typeBits], x, y });
      }

      return clicks;
    } catch {
      return false;
    }
  }

  //For sending to mscoach solver, adapted from mscoach code
  static getCompressedData(tilesArray, minesArray) {
    // this identifies obvious mines
    //this.resetForAnalysis(false, true);
    const width = minesArray.length;
    const height = minesArray[0].length;

    const totalMines = minesArray.flat().filter((val) => val).length;

    let data = "";

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const tile = tilesArray[x][y];

        if (minesArray[x][y] && tile.state === CONSTANTS.FLAG) {
          if (tile.state === CONSTANTS.FLAG) {
            // Correctly flagged mine
            data = data + "F";
          } else {
            // Mine that are not flagged.
            // If we wanted a more efficient representation, then we'd use "I" instead of "H" for solver found mines
            // and then these would be "inflated" and therefore make the representation more compact
            // we don't do this as long URLs still seem to usually parse.
            data = data + "H";
          }
        } else if (typeof tile.state === "number") {
          // Numbers
          // These get inflated when next to mines

          const originalTileNumber = tile.state;

          let reduceBy = 0;
          for (let i = x - 1; i <= x + 1; i++) {
            for (let j = y - 1; j <= y + 1; j++) {
              if (i < 0 || i >= width || j < 0 || j >= height) {
                continue; //Out of bounds
              }
              if (i === x && j === y) {
                continue; //Skip self (Not strictly needed, but for clarity)
              }
              if (
                minesArray[i][j] &&
                tilesArray[i][j].state === CONSTANTS.FLAG
              ) {
                //Numbers next to flags get their value reduced.
                //Mscoach also does this for solver deducable flags, but this is overkill for us
                reduceBy++;
              }
            }
          }

          if (reduceBy > originalTileNumber) {
            throw new Error(
              `Tile at x: ${x}, y: ${y} has too many flags around it, can't compress invalid data`
            );
          }
          data = data + (originalTileNumber - reduceBy);
        } else {
          // Anything else gets hidden (this may include wrongly placed flags)
          data = data + "H";
        }
      }
    }

    const compressor = new Compressor();

    let cWidth = compressor.compressNumber(width, 2);
    let cHeight = compressor.compressNumber(height, 2);
    let cMines = compressor.compressNumber(totalMines, 4);

    let cBoard = compressor.compress(data);

    let output = cWidth + cHeight + cMines + cBoard;

    console.log(
      "Compressed data length " + output.length + " analysis=" + output
    );

    return {
      width: width,
      height: height,
      mineCount: totalMines,
      analysis: output,
    };
  }

  static getMbfBinaryData(mines) {
    const width = mines.length;
    const height = mines[0].length;

    /*
      mbf structure:
      first two bytes - width, height
      next two bytes - mine count (goes up to 65535 mines)
      rest - coords of mines. Each coord is 2 bytes, first byte is x, second byte is y.
    */
    const totalMines = mines.flat().filter((val) => val).length;
    const mbfData = new Uint8Array(4 + totalMines * 2); //Max size needed

    mbfData[0] = width;
    mbfData[1] = height;
    mbfData[2] = (totalMines >> 8) & 0xff;
    mbfData[3] = totalMines & 0xff;

    let mineIndex = 0;
    for (let x = 0; x < width; x++) {
      for (let y = 0; y < height; y++) {
        if (mines[x][y]) {
          mbfData[4 + mineIndex * 2] = x;
          mbfData[4 + mineIndex * 2 + 1] = y;
          mineIndex++;
        }
      }
    }

    return mbfData;
  }

  static getMbfAsHexString(mines) {
    const mbfData = this.getMbfBinaryData(mines);

    //Convert to hex string
    let hexString = mbfData.toHex();

    //Add spaces between bytes
    hexString = hexString.match(/.{1,2}/g).join(" ");

    return hexString;
  }

  static readFromMbfBinaryData(mbfData) {
    /*
      mbf structure:
      first two bytes - width, height
      next two bytes - mine count (goes up to 65535 mines)
      rest - coords of mines. Each coord is 2 bytes, first byte is x, second byte is y.
    */

    if (mbfData.length < 4) {
      throw new Error("MBF data is too short to contain header information");
    }

    if (mbfData.length % 2 !== 0) {
      throw new Error("MBF data has odd length which is invalid");
    }

    const width = mbfData[0];
    const height = mbfData[1];
    const mineCount = (mbfData[2] << 8) | mbfData[3];

    const mines = new Array(width)
      .fill(0)
      .map(() => new Array(height).fill(false));

    for (let i = 4; i < mbfData.length; i += 2) {
      let x = mbfData[i];
      let y = mbfData[i + 1];

      if (x >= width || y >= height) {
        throw new Error(
          `Coordinates found outside board when parsing MBF. Board size is ${width}x${height}, but mine found at (${x},${y})`
        );
      }

      mines[x][y] = true;
    }

    //validate mines are correct
    const calculatedMineCount = mines.flat().filter((val) => val).length;
    if (calculatedMineCount !== mineCount) {
      throw new Error(
        `Mine count mismatch when reading MBF string. Expected ${mineCount}, got ${calculatedMineCount}`
      );
    }

    return mines;
  }

  static readFromMbfString(mbfString) {
    //Remove spaces and convert from hex string to Uint8Array
    const hexString = mbfString.replace(/\s/g, "");

    if (!/^(?:[a-f0-9]{2})+$/i.test(hexString)) {
      throw new Error(
        "Hex string contains invalid characters or has odd length"
      );
    }

    //Convert string to Uint8Array. Could switch to https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Uint8Array/fromHex when it's more widely supported
    const mbfData = Uint8Array.from(
      hexString.match(/[a-f0-9]{2}/gi).map((byte) => parseInt(byte, 16))
    );

    return this.readFromMbfBinaryData(mbfData);
  }

  static calcBoardProbability(probCalcBoard, mineCount) {
    if (!isWasmAvailable()) {
      //Throw a error so callers lack of wasm can be caught elsewhere
      throw new Error(
        "WebAssembly unavailable: cannot calculate probabilities"
      );
    }

    //Create board structure needed by mstoollib
    /*
      https://docs.rs/ms_toollib/latest/ms_toollib/index.html

      numbers (translated)
      0   Represents empty
      1   to 8represent the numbers 1 to 8
      10  This indicates that the page is not open.
      11  This represents either what the algorithm considers a mine (100% correct), or what the player marks as a mine in the game (the player believes it's a mine, but the player might be wrong).
      12  This means the algorithm has determined that the location is not a mine, but the player hasn't activated it yet, so it still appears as if it's not activated.
      14  This indicates a mine that was marked with an "X" after you stepped on it and lost the game.
      15  Stepping on a landmine means the game is lost; the corresponding color is red.
      16  This indicates a white mine with an opaque background; other mines will be displayed after a failure.
      18  This indicates that in the game, cells that appear to be 0 due to double-click highlighting are highlighted.
    */

    let [probabilities, mineCountInfo] = cal_probability_onboard(
      probCalcBoard,
      mineCount
    );

    //Round probabilities to 12 decimal places to avoid floating point issues
    probabilities = probabilities.map((col) =>
      col.map((p) => Math.round(p * 10 ** 12) / 10 ** 12)
    );

    return probabilities;
  }
}

class BitPacker {
  constructor() {
    this.bits = [];
    this.bitPos = 0;
  }

  writeBits(value, bitCount) {
    for (let i = bitCount - 1; i >= 0; i--) {
      const bit = (value >> i) & 1;
      const byteIndex = Math.floor(this.bitPos / 8);
      const bitOffset = 7 - (this.bitPos % 8);

      if (this.bits[byteIndex] === undefined) {
        this.bits[byteIndex] = 0;
      }
      this.bits[byteIndex] |= bit << bitOffset;

      this.bitPos++;
    }
  }

  getBytes() {
    return new Uint8Array(this.bits);
  }
}

class BitUnpacker {
  constructor(bytes) {
    this.bytes = bytes;
    this.bitPos = 0;
  }

  readBits(bitCount) {
    let value = 0;
    for (let i = 0; i < bitCount; i++) {
      const byteIndex = Math.floor(this.bitPos / 8);
      const bitOffset = 7 - (this.bitPos % 8);
      const bit = (this.bytes[byteIndex] >> bitOffset) & 1;
      value = (value << 1) | bit;
      this.bitPos++;
    }
    return value;
  }
}

//From https://github.com/DavidNHill/JSMinesweeper/blob/master/Minesweeper/client/Board.js
class Compressor {
  constructor() {
    this.BASE62 =
      "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

    // this array decides how many digits to allocate to each value on the board
    // [0, 1, 2, 3, 4, 5, 6, 7, 8, hidden flag, HIDDEN, FLAG, overflagged]
    this.VALUES = [
      "0",
      "1",
      "2",
      "3",
      "4",
      "5",
      "6",
      "7",
      "8",
      "I",
      "H",
      "F",
      "O",
    ];
    this.BASES = [10, 7, 5, 5, 4, 3, 3, 1, 1, 4, 10, 8, 1];
    this.digits = [];

    let start = 0;
    for (const n of this.BASES) {
      this.digits.push(this.BASE62.substring(start, start + n));
      start = start + n;
    }

    //console.log(this.digits);
  }

  compress(input) {
    let output = "";

    let count = 0;
    let prevChar = "";
    for (let i = 0; i < input.length; i++) {
      let currChar = input.charAt(i);

      if (prevChar == "") {
        prevChar = currChar;
        count = 1;
      } else if (currChar == prevChar) {
        count++;
      } else {
        // add the compressed data
        output = output + this.compressFragment(prevChar, count);

        // start counting the new data
        prevChar = currChar;
        count = 1;
      }
    }

    // add the final compressed data
    output = output + this.compressFragment(prevChar, count);

    //console.log("Compressed data length " + output.length + " data: " + output);

    return output;
  }

  // compress 'length' characters 'char'
  compressFragment(char, length) {
    // find the compression details

    let index = this.VALUES.indexOf(char);
    if (index == -1) {
      console.log(
        "Unable to find the value '" +
          char +
          "' in the compression values array"
      );
      return "";
    }

    let digits = this.digits[index];
    let base = digits.length;

    // for values with only 1 allocated value return that value 'length' times.
    if (base == 1) {
      return digits.repeat(length);
    }

    let output = "";

    while (length != 0) {
      let digit = length % base;
      output = digits[digit] + output;

      length = (length - digit) / base;
    }

    //console.log(output);

    return output;
  }

  decompress(input) {
    let output = "";

    let count = 0;
    let prevChar = "";
    for (let i = 0; i < input.length; i++) {
      let testChar = input.charAt(i);

      let index = this.digits.findIndex((element) =>
        element.includes(testChar)
      );

      // the value this character represents and the count it represents
      let currChar = this.VALUES[index];
      let currCount = this.digits[index].indexOf(testChar);
      let base = this.digits[index].length;

      if (prevChar == "") {
        prevChar = currChar;
        count = currCount;
      } else if (currChar == prevChar) {
        if (base == 1) {
          count++;
        } else {
          count = count * base + currCount;
        }
      } else {
        // add the compressed data
        output = output + prevChar.repeat(count);

        // start counting the new data
        prevChar = currChar;

        if (base == 1) {
          count = 1;
        } else {
          count = currCount;
        }
      }
    }

    // add the final compressed data
    output = output + prevChar.repeat(count);

    //console.log("Decompressed data length " + output.length + " data: " + output);

    return output;
  }

  compressNumber(number, size) {
    const base = this.BASE62.length;

    let output = "";
    for (let i = 0; i < size; i++) {
      let digit = number % base;
      output = this.BASE62[digit] + output;
      number = (number - digit) / base;
    }

    return output;
  }

  decompressNumber(value) {
    const base = this.BASE62.length;

    let output = 0;
    for (let i = 0; i < value.length; i++) {
      let digit = this.BASE62.indexOf(value.charAt(i));

      output = output * base + digit;
    }

    return output;
  }
}

export default Algorithms;
