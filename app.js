const htmlInput = document.getElementById("htmlInput");
const cssInput = document.getElementById("cssInput");

const preview = document.getElementById("preview");
const output = document.getElementById("output");

const renderButton = document.getElementById("renderButton");
const saveButton = document.getElementById("saveButton");

let renderedCanvas = null;

// Monotonic id of the latest preview content. Bumped on every edit or
// explicit preview rebuild, so we can tell whether the displayed canvas
// still matches what the user is looking at.
let previewVersion = 0;

// Id of the canvas that was produced from the current preview.
let renderedPreviewVersion = -1;

// Monotonic id handed to each render request. Only the newest in-flight
// render is allowed to publish its result, so a slow render that
// resolves after a newer one can never overwrite the newer output.
let renderSequence = 0;

function updatePreview() {
    preview.innerHTML = htmlInput.value;

    const oldStyle =
        document.getElementById("userStyles");

    if (oldStyle) {
        oldStyle.remove();
    }

    const style = document.createElement("style");

    style.id = "userStyles";
    style.textContent = cssInput.value;

    document.head.appendChild(style);

    previewVersion++;
}

async function runRender() {
    updatePreview();

    const sequence = ++renderSequence;
    const versionAtRequest = previewVersion;

    output.innerHTML = "";

    try {
        const canvas = await DOMRander.toCanvas(
            preview,
            {
                scale: 2,
                backgroundColor: null
            }
        );

        // A newer render was started while this one was running.
        // Its output is the authoritative one, so discard this canvas.
        if (sequence !== renderSequence) {
            return null;
        }

        renderedCanvas = canvas;
        renderedPreviewVersion = versionAtRequest;

        output.innerHTML = "";
        output.appendChild(canvas);

        return canvas;
    } catch (error) {
        if (sequence !== renderSequence) {
            return null;
        }

        console.error(error);

        renderedCanvas = null;
        renderedPreviewVersion = -1;

        output.innerHTML =
            `<pre class="error">${error.message}</pre>`;

        throw error;
    }
}

htmlInput.addEventListener(
    "input",
    updatePreview
);

cssInput.addEventListener(
    "input",
    updatePreview
);

renderButton.addEventListener(
    "click",
    () => {
        runRender().catch(() => {});
    }
);

saveButton.addEventListener(
    "click",
    async () => {
        // If the preview changed since the last successful render
        // (or no render exists yet), produce a fresh canvas first so
        // the PNG always matches what the user currently sees.
        if (
            !renderedCanvas ||
            renderedPreviewVersion !== previewVersion
        ) {
            try {
                await runRender();
            } catch (_) {
                return;
            }
        }

        if (
            !renderedCanvas ||
            renderedPreviewVersion !== previewVersion
        ) {
            return;
        }

        const link =
            document.createElement("a");

        link.download =
            `DOMRander-${Date.now()}.png`;

        link.href =
            renderedCanvas.toDataURL(
                "image/png"
            );

        link.click();
    }
);

// Exposed for automated verification of the sequence/version guard.
window.__DOMRanderPlayground = {
    runRender,
    updatePreview,
    get renderSequence() {
        return renderSequence;
    },
    get previewVersion() {
        return previewVersion;
    },
    get renderedPreviewVersion() {
        return renderedPreviewVersion;
    },
    get canvas() {
        return renderedCanvas;
    }
};

updatePreview();
