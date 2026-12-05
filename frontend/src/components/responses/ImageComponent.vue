<template>
  <v-sheet
    class="wrapper-sheet image-response-sheet"
    color="#2d2f35"
    border="md"
    data-testid="image-response"
  >
    <div
      v-if="loading"
      class="d-flex justify-center align-center py-8"
      data-testid="image-loading"
    >
      <v-progress-circular
        indeterminate
        color="purple-lighten-3"
        size="48"
      ></v-progress-circular>
    </div>

    <img
      v-if="imageUrl"
      :src="imageUrl"
      :alt="altText"
      class="response-image"
      data-testid="response-image"
      @error="handleImageError"
    />

    <div
      v-if="imageUrl && metaText"
      class="image-meta mt-2"
      data-testid="image-meta"
    >
      {{ metaText }}
    </div>

    <v-alert
      v-if="errorMessage"
      class="mt-4"
      type="error"
      :text="errorMessage"
      data-testid="image-error"
    >
    </v-alert>
  </v-sheet>
</template>

<script>
import { ref, watch, defineComponent, onUnmounted } from "vue";
import {
  readResponseBytes,
  sniffImageMimeType,
  normalizeContentType,
  formatByteSize,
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
    responseDataPropertyName: {
      type: String,
      default: "result",
    },
  },
  setup(props) {
    const imageUrl = ref("");
    const errorMessage = ref("");
    const loading = ref(false);
    const metaText = ref("");

    // The object URL currently owned by this component instance. It is revoked
    // as soon as a newer response replaces it, and again on unmount — never
    // left for the browser to clean up at page teardown.
    let activeObjectUrl = null;
    // Monotonic token: only the latest watcher run is allowed to publish.
    let runSequence = 0;
    let activeController = null;

    const revokeActiveUrl = () => {
      if (activeObjectUrl) {
        URL.revokeObjectURL(activeObjectUrl);
        activeObjectUrl = null;
      }
    };

    watch(
      [() => props.responseData, () => props.responseConfig],
      (
        [responseData, responseConfig],
        _previous,
        onCleanup
      ) => {
        // A new response (or config) supersedes the previous read: cancel the
        // in-flight body read and invalidate any late result.
        runSequence += 1;
        const currentRun = runSequence;

        if (activeController) {
          activeController.abort();
          activeController = null;
        }
        const controller = new AbortController();
        activeController = controller;

        // Drop the previous image bytes/URL immediately so a switch never
        // keeps showing the old response.
        revokeActiveUrl();
        imageUrl.value = "";
        metaText.value = "";
        errorMessage.value = "";

        onCleanup(() => {
          controller.abort();
        });

        const isCurrentRun = () =>
          currentRun === runSequence && !controller.signal.aborted;

        const load = async () => {
          if (!responseData) {
            loading.value = false;
            return;
          }
          // The request layer emits "" on failure; the parent may also pass
          // non-Response payloads in other usages — treat those as empty.
          if (
            typeof responseData !== "object" ||
            typeof responseData.arrayBuffer !== "function"
          ) {
            loading.value = false;
            return;
          }

          loading.value = true;
          try {
            const bytes = await readResponseBytes(
              responseData,
              controller.signal
            );
            if (!isCurrentRun()) {
              return; // late result from a superseded response: discard
            }

            const headerContentType =
              typeof responseData.headers?.get === "function"
                ? responseData.headers.get("content-type")
                : "";
            const declaredType =
              typeof responseConfig === "string"
                ? responseConfig
                : responseConfig?.contentType ||
                  responseConfig?.type ||
                  "";
            const mimeType = sniffImageMimeType(
              bytes,
              headerContentType || declaredType
            );

            if (!mimeType) {
              throw new Error(
                `Response payload is not a decodable image ` +
                  `(content-type: ${
                    normalizeContentType(headerContentType) ||
                    normalizeContentType(declaredType) ||
                    "unknown"
                  }). The hexadecimal view is used for binary data.`
              );
            }

            // Re-wrap the bytes with the *actual* image MIME type so the
            // object URL / <img> decode PNG and JPEG correctly even when the
            // server labelled the payload application/octet-stream.
            const blob = new Blob([bytes], { type: mimeType });
            const objectUrl = URL.createObjectURL(blob);

            if (!isCurrentRun()) {
              // A newer response won the race while we were building the URL.
              URL.revokeObjectURL(objectUrl);
              return;
            }

            activeObjectUrl = objectUrl;
            imageUrl.value = objectUrl;
            metaText.value = `${mimeType} · ${formatByteSize(bytes.length)}`;
          } catch (error) {
            if (!isCurrentRun() || isAbortError(error)) {
              return;
            }
            console.error(error);
            errorMessage.value =
              error?.message || "Failed to load image response.";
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

    const handleImageError = () => {
      errorMessage.value =
        "The image response could not be decoded by the browser.";
    };

    onUnmounted(() => {
      // Stop any pending read and release the object URL owned by this
      // instance. Switching responses already revokes the previous URL.
      runSequence += 1;
      if (activeController) {
        activeController.abort();
        activeController = null;
      }
      revokeActiveUrl();
    });

    return {
      imageUrl,
      errorMessage,
      loading,
      metaText,
      altText: "Image response",
      handleImageError,
    };
  },
});
</script>

<style scoped>
.response-image {
  max-width: 100%;
  max-height: 100%;
  display: block;
  margin: auto;
}

.image-meta {
  text-align: center;
  color: #b39ddb;
  font-family: monospace;
  font-size: 0.85rem;
}
</style>
