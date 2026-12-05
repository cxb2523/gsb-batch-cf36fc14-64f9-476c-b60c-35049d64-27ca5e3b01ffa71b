<template>
  <v-sheet
    class="wrapper-sheet hexdump-sheet"
    color="#2d2f35"
    border="md"
    data-testid="octet-stream-response"
  >
    <div
      v-if="loading"
      class="d-flex justify-center align-center py-6"
      data-testid="hex-loading"
    >
      <v-progress-circular
        indeterminate
        color="purple-lighten-3"
        size="40"
      ></v-progress-circular>
    </div>

    <div v-if="errorMessage" class="mb-3">
      <v-alert type="error" :text="errorMessage" data-testid="hex-error"></v-alert>
    </div>

    <div
      v-if="hexRows.length > 0"
      class="hex-dump"
      data-testid="hex-dump"
      role="table"
      aria-label="Binary response hexadecimal dump"
    >
      <div
        v-for="row in hexRows"
        :key="row.key"
        class="hex-row"
        role="row"
        :data-address="row.address"
        data-testid="hex-row"
      >
        <span
          class="hex-address address-column"
          role="cell"
          data-testid="hex-address"
          >{{ row.address }}</span
        >
        <span
          class="hex-bytes hexdump-column"
          role="cell"
          data-testid="hex-bytes"
          >{{ row.hex }}</span
        >
        <span
          class="hex-text textual-column"
          role="cell"
          data-testid="hex-text"
          >{{ row.text }}</span
        >
      </div>
    </div>

    <div
      v-if="contentLength > 0"
      class="d-flex justify-space-between align-center mt-3 hex-pagination"
      data-testid="hex-pagination"
    >
      <div data-testid="hex-progress">
        {{ displayedByteCount }} / {{ contentLength }}
      </div>
      <div class="d-flex ga-3" v-if="contentLength > displayedByteCount">
        <v-btn
          data-testid="load-more"
          @click="loadMore"
          :disabled="loading"
        >
          Load More
        </v-btn>
        <v-btn
          data-testid="load-all"
          @click="loadAll"
          :disabled="loading"
        >
          Load All
        </v-btn>
      </div>
    </div>
  </v-sheet>
</template>

<script>
import { ref, computed, watch, defineComponent, onUnmounted } from "vue";
import {
  readResponseBytes,
  buildHexRows,
  DEFAULT_BYTES_PER_LINE,
  DEFAULT_LOADING_STEP,
  isAbortError,
} from "@/utils/binaryResponse";

export default defineComponent({
  props: {
    responseData: {
      type: Object,
      required: true,
    },
    responseConfig: {
      type: [Object, String],
      required: true,
    },
    bytesPerLine: {
      type: Number,
      default: DEFAULT_BYTES_PER_LINE,
    },
    loadingStep: {
      type: Number,
      default: DEFAULT_LOADING_STEP,
    },
  },
  setup(props) {
    // Full bytes of the CURRENT response only. Replaced (never appended to)
    // whenever a new response arrives.
    const bytes = ref(null);
    // Number of bytes rendered from the start of the current payload.
    // Reset to the first page on every response switch.
    const visibleByteCount = ref(props.loadingStep);
    const contentLength = ref(0);
    const loading = ref(false);
    const errorMessage = ref("");

    let runSequence = 0;
    let activeController = null;

    const bytesPerLine = computed(() => props.bytesPerLine);
    const displayedByteCount = computed(() =>
      Math.min(visibleByteCount.value, contentLength.value)
    );
    const hexRows = computed(() =>
      buildHexRows(
        bytes.value,
        displayedByteCount.value,
        bytesPerLine.value
      )
    );

    const resetPagination = () => {
      bytes.value = null;
      contentLength.value = 0;
      visibleByteCount.value = props.loadingStep;
      errorMessage.value = "";
    };

    watch(
      [() => props.responseData, () => props.responseConfig],
      (
        [responseData],
        _previous,
        onCleanup
      ) => {
        // Supersede any in-flight read from the previous response and make
        // sure no late old result can write into this view.
        runSequence += 1;
        const currentRun = runSequence;

        if (activeController) {
          activeController.abort();
          activeController = null;
        }
        const controller = new AbortController();
        activeController = controller;

        // Discard previous bytes and reset pagination BEFORE reading the new
        // response, so switching never leaves the old dump on screen.
        resetPagination();

        onCleanup(() => {
          controller.abort();
        });

        const isCurrentRun = () =>
          currentRun === runSequence && !controller.signal.aborted;

        const load = async () => {
          if (
            !responseData ||
            typeof responseData !== "object" ||
            typeof responseData.arrayBuffer !== "function"
          ) {
            loading.value = false;
            return;
          }

          loading.value = true;
          try {
            const payload = await readResponseBytes(
              responseData,
              controller.signal
            );
            if (!isCurrentRun()) {
              return; // stale read: do not touch the current view
            }

            // Replace the byte data wholesale; the computed rows rebuild from
            // the reset pagination offset.
            bytes.value = payload;
            contentLength.value = payload.length;
            visibleByteCount.value = Math.min(
              props.loadingStep,
              payload.length
            );
          } catch (error) {
            if (!isCurrentRun() || isAbortError(error)) {
              return;
            }
            console.error(error);
            errorMessage.value =
              error?.message || "Failed to read binary response.";
          } finally {
            if (isCurrentRun()) {
              loading.value = false;
            }
          }
        };

        load();
      },
      { immediate: true }
    );

    const loadMore = () => {
      // Pagination is pure offset growth over the current response bytes.
      visibleByteCount.value = Math.min(
        contentLength.value,
        visibleByteCount.value + props.loadingStep
      );
    };

    const loadAll = () => {
      visibleByteCount.value = contentLength.value;
    };

    onUnmounted(() => {
      runSequence += 1;
      if (activeController) {
        activeController.abort();
        activeController = null;
      }
    });

    return {
      hexRows,
      loading,
      errorMessage,
      contentLength,
      displayedByteCount,
      loadMore,
      loadAll,
    };
  },
});
</script>

<style scoped>
.hex-dump {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas,
    "Liberation Mono", monospace;
  font-size: 0.85rem;
  line-height: 1.5;
  overflow-x: auto;
  padding-bottom: 0.25rem;
}

/* One grid row per 16 bytes: fixed address column, fixed-width hex column,
   fixed-width ASCII column. Because every row uses the same template and the
   cells are padded to identical widths, the three columns stay aligned while
   paging and after switching responses. */
.hex-row {
  display: grid;
  grid-template-columns: 8.5ch minmax(47ch, auto) 17ch;
  column-gap: 1.25rem;
  white-space: pre;
}

.hex-address {
  color: #66bb6a;
  user-select: none;
}

.hex-bytes {
  color: #e0e0e0;
  letter-spacing: 0;
}

.hex-text {
  color: #ce93d8;
}

.hex-pagination {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: #b0bec5;
}
</style>
