<template>
  <q-card square style="float: left; margin-bottom: 10px">
    <q-card-section>
      <span class="text-h6">{{ ziniExploreRunnerState.title }}</span
      ><br />
      Expected Duration: {{ ziniExploreRunnerState.expectedDuration }}<br />
      Expected Finish Time: {{ ziniExploreRunnerState.expectedFinishTime
      }}<br />
      <template v-if="ziniExploreRunnerState.iterations">
        {{ ziniExploreRunnerState.iterations }}<br />
      </template>
      <template v-if="ziniExploreRunnerState.candidates">
        Candidates: {{ ziniExploreRunnerState.candidates }}<br />
        States: {{ ziniExploreRunnerState.states }}<br />
      </template>
      <br />
      <q-btn
        @click="game.board.ziniExplore.killZiniRunner()"
        color="negative"
        label="Cancel"
      ></q-btn>
    </q-card-section>
  </q-card>
</template>

<script setup>
import { ziniExploreRunnerState } from "src/composables/useSettings";

defineOptions({
  name: "DeepChainRunnerPanel",
});

import { inject } from "vue";
const game = inject("game");
</script>
