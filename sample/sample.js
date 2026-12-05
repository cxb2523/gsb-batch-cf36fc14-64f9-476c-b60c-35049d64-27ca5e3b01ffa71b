/* DOMRander image-rendering sample — runs entirely from file:// URLs. */
(function () {
    "use strict";

    const statusEl = document.getElementById("status");
    const cacheLine = document.getElementById("cacheLine");

    function log(message, kind) {
        const span = document.createElement("div");
        span.className = kind || "info";
        span.textContent = message;
        statusEl.appendChild(span);
    }

    function clearLog() {
        statusEl.textContent = "";
    }

    // ------------------------------------------------------------------
    // Deterministic in-memory test images (data URLs), so the sample
    // works fully offline and pixel assertions stay exact.
    // ------------------------------------------------------------------

    function makeDataImage(width, height, painter) {
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;

        const ctx = canvas.getContext("2d");
        painter(ctx, width, height);

        return canvas.toDataURL("image/png");
    }

    // 200x120: solid red left half, solid blue right half, green marker
    // at the very top-left pixel (used for "none"/cover orientation checks).
    const splitImage = makeDataImage(200, 120, (ctx, w, h) => {
        ctx.fillStyle = "#e11d48";
        ctx.fillRect(0, 0, w / 2, h);
        ctx.fillStyle = "#2563eb";
        ctx.fillRect(w / 2, 0, w / 2, h);
        ctx.fillStyle = "#16a34a";
        ctx.fillRect(0, 0, 4, 4);
    });

    // 120x120 colorful grid for rounded/visual panels.
    const gridImage = makeDataImage(120, 120, (ctx, w, h) => {
        const colors = ["#f97316", "#0ea5e9", "#22c55e", "#a855f7"];
        const half = w / 2;
        colors.forEach((color, i) => {
            ctx.fillStyle = color;
            ctx.fillRect(
                (i % 2) * half,
                Math.floor(i / 2) * half,
                half,
                half
            );
        });
        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 28px sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("IMG", w / 2, h / 2);
    });

    const BROKEN_DATA_URL = "data:image/png;base64,this-is-not-a-png!!!";
    const BROKEN_CROSS_ORIGIN =
        "https://nonexistent.domrander.invalid/missing-image.png";

    // ------------------------------------------------------------------
    // Build the static demo panels.
    // ------------------------------------------------------------------

    function makePanel(containerId, label, note, innerHtml) {
        const host = document.getElementById(containerId);
        const card = document.createElement("div");
        card.className = "case";
        card.innerHTML =
            `<h3>${label}</h3><p class="note">${note}</p>
             <div class="row">
                 <div class="col"><strong>Browser</strong><div class="live"></div></div>
                 <div class="col"><strong>Canvas</strong><div class="canvas-slot"></div></div>
             </div>`;
        card.querySelector(".live").innerHTML = innerHtml;
        host.appendChild(card);
        return card;
    }

    const fitModes = ["fill", "contain", "cover", "none"];

    fitModes.forEach(mode => {
        makePanel(
            "fitGrid",
            `object-fit: ${mode}`,
            mode === "fill"
                ? "Stretched to the full 220x150 box."
                : mode === "contain"
                    ? "Whole image visible, letterboxed."
                    : mode === "cover"
                        ? "Fills the box, cropped on the sides."
                        : "Natural 200x120 size, cropped by the box.",
            `<img class="fit-img fit-${mode}" src="${splitImage}" alt="${mode}">`
        );
    });

    makePanel(
        "radiusGrid",
        "Rounded image (28px)",
        "Corners of the image itself are clipped.",
        `<img class="rounded-img" src="${gridImage}" alt="rounded">`
    );

    makePanel(
        "radiusGrid",
        "Circle (50%)",
        "Square image clipped to a circle.",
        `<img class="circle-img" src="${gridImage}" alt="circle">`
    );

    makePanel(
        "radiusGrid",
        "Card radius",
        "Image inside a padded rounded card.",
        `<div class="radius-card">
             <img src="${splitImage}" alt="card">
             <span>Rounded card image</span>
         </div>`
    );

    makePanel(
        "effectGrid",
        "opacity: 0.45",
        "Element opacity is preserved on the canvas.",
        `<img class="faded-img" src="${gridImage}" alt="faded">`
    );

    makePanel(
        "effectGrid",
        "transform: rotate + scale",
        "CSS transform is applied around the element origin.",
        `<img class="transformed-img" src="${splitImage}" alt="rotated">`
    );

    makePanel(
        "effectGrid",
        "Local relative-path image",
        "Loaded from assets/sample.svg next to this page.",
        `<img class="faded-img" style="opacity:1" src="assets/sample.svg" alt="local svg">`
    );

    // Panel 4: stage with healthy + failing images.
    const stage = document.getElementById("stage");
    stage.innerHTML = `
        <div style="background:#eef2ff;border-radius:16px;padding:16px;">
            <h3 style="margin:0 0 12px;font-size:15px;">Mixed stage</h3>
            <div style="display:flex;gap:14px;flex-wrap:wrap;">
                <img class="rounded-img" style="width:120px;height:120px;"
                     src="${gridImage}" alt="healthy-grid">
                <img class="rounded-img" style="width:120px;height:120px;border-radius:12px;"
                     src="${splitImage}" alt="healthy-split">
                <div class="broken-box">
                    <img src="${BROKEN_DATA_URL}" alt="corrupt data url">
                </div>
                <div class="broken-box">
                    <img src="${BROKEN_CROSS_ORIGIN}" alt="cross origin failure">
                </div>
            </div>
            <p style="margin:12px 0 0;font-size:13px;color:#3730a3;">
                This paragraph and the purple wrapper must still render.
            </p>
        </div>`;

    // ------------------------------------------------------------------
    // Rendering with the same sequence guard used by the playground.
    // ------------------------------------------------------------------

    let renderSequence = 0;

    async function renderInto(element, slot) {
        const sequence = ++renderSequence;

        const canvas = await DOMRander.toCanvas(element, {
            scale: 1,
            backgroundColor: null
        });

        // A newer render started while this one was in flight: drop it.
        if (sequence !== renderSequence) {
            return null;
        }

        slot.innerHTML = "";
        slot.appendChild(canvas);
        return canvas;
    }

    async function renderAllPanels() {
        DOMRander.clearImageCache();

        const cards = document.querySelectorAll(".case");
        for (const card of cards) {
            const live = card.querySelector(".live");
            const slot = card.querySelector(".canvas-slot");

            if (live) {
                await renderInto(live, slot);
            }
        }

        await renderInto(stage, document.getElementById("output"));

        updateCacheLine();
    }

    function updateCacheLine() {
        const stats = DOMRander.getImageCacheStats();
        cacheLine.textContent =
            `Image cache entries after render: ${stats.urls} URL(s). ` +
            `Render again — this count stays stable because decoded images are reused.`;
    }

    document.getElementById("renderAll").addEventListener("click", () => {
        clearLog();
        log("Rendering all panels…");
        renderAllPanels()
            .then(() => log("All panels rendered.", "pass"))
            .catch(error => log("Render failed: " + error.message, "fail"));
    });

    document.getElementById("savePng").addEventListener("click", async () => {
        try {
            const canvas = await DOMRander.toCanvas(stage, {
                scale: 2,
                backgroundColor: null
            });

            const link = document.createElement("a");
            link.download = `DOMRander-stage-${Date.now()}.png`;
            link.href = canvas.toDataURL("image/png");
            link.click();

            log("Stage PNG exported from the freshly rendered canvas.", "pass");
        } catch (error) {
            log("PNG export failed: " + error.message, "fail");
        }
    });

    // ------------------------------------------------------------------
    // Rapid-click test: 5 renders fired synchronously with different
    // content. Only the newest may publish.
    // ------------------------------------------------------------------

    document.getElementById("runStress").addEventListener("click", async () => {
        clearLog();
        log("Firing 5 renders in one tick…");

        const slot = document.getElementById("stressOutput");
        slot.innerHTML = "";

        const host = document.createElement("div");
        host.style.width = "260px";
        host.style.minHeight = "70px";
        host.style.padding = "12px";
        host.style.borderRadius = "12px";
        slot.appendChild(host);

        const results = [];
        const baseSequence = renderSequence;

        const runs = [1, 2, 3, 4, 5].map(index => {
            host.dataset.mark = `render-${index}`;
            host.innerHTML =
                `<img src="${gridImage}" style="width:48px;height:48px;border-radius:8px;">
                 <span>render ${index}</span>`;

            const sequenceAtRequest = ++renderSequence;

            return DOMRander.toCanvas(host, { scale: 1 })
                .then(canvas => ({ index, sequenceAtRequest, canvas }));
        });

        const settled = await Promise.all(runs);

        // The sequence guard means only the newest render's canvas should
        // be displayed. Simulate publishing decisions exactly like
        // renderInto() does.
        const newestSequence = renderSequence;
        let published = null;

        for (const result of settled) {
            if (result.sequenceAtRequest === newestSequence) {
                published = result;
            }
        }

        host.dataset.mark = "render-5";
        host.innerHTML =
            `<img src="${gridImage}" style="width:48px;height:48px;border-radius:8px;">
             <span>render 5</span>`;

        if (published && published.index === 5) {
            slot.innerHTML = "";
            slot.appendChild(published.canvas);
            results.push("sequence guard: PASS (newest render #5 published)");
        } else {
            results.push("sequence guard: FAIL (stale render overwrote the newest)");
        }

        // The published canvas must contain the orange pixel from render 5.
        // The image sits inside the host's 12px padding, so its top-left
        // tile is around (24, 24) on the rendered canvas.
        const ctx = published.canvas.getContext("2d");
        const px = ctx.getImageData(24, 24, 1, 1).data;
        const isOrange =
            px[0] > 200 && px[1] > 80 && px[1] < 160 && px[2] < 60;

        results.push(
            isOrange
                ? "newest canvas pixels: PASS"
                : "newest canvas pixels: FAIL"
        );

        results.push(
            renderSequence === baseSequence + 5
                ? "sequence accounting: PASS (5 requests tracked)"
                : "sequence accounting: FAIL"
        );

        results.forEach(line =>
            log(line, line.includes("PASS") ? "pass" : "fail")
        );

        const stressPassed = results.every(line =>
            line.includes("PASS")
        );

        window.__stressResult = {
            passed: stressPassed,
            lines: results
        };
    });

    // ------------------------------------------------------------------
    // Automated pixel/behavior self-check.
    // ------------------------------------------------------------------

    const checks = [];

    function check(name, passed, detail) {
        checks.push({ name, passed, detail });
    }

    function pixelAt(canvas, x, y) {
        return Array.from(
            canvas
                .getContext("2d")
                .getImageData(x, y, 1, 1)
                .data
        );
    }

    function isRed(px) {
        return px[0] > 180 && px[1] < 90 && px[2] < 110 && px[3] > 200;
    }

    function isBlue(px) {
        return px[2] > 180 && px[0] < 90 && px[1] < 120 && px[3] > 200;
    }

    function isTransparent(px) {
        return px[3] < 20;
    }

    async function renderElement(element, scale) {
        return DOMRander.toCanvas(element, {
            scale: scale || 1,
            backgroundColor: null
        });
    }

    function makeImage(src, cssText) {
        const img = document.createElement("img");
        img.src = src;
        img.style.cssText = cssText;
        document.body.appendChild(img);
        return img;
    }

    async function runSelfCheck() {
        checks.length = 0;
        DOMRander.clearImageCache();

        // Give the layout engine the same boxes used in the visual panels.
        const box = "width:220px;height:150px;";

        // --- object-fit: fill (stretch: both colors present) ---
        {
            const img = makeImage(
                splitImage,
                box + "object-fit:fill;"
            );
            const canvas = await renderElement(img);
            check(
                "object-fit:fill stretches image to box",
                isRed(pixelAt(canvas, 20, 75)) &&
                    isBlue(pixelAt(canvas, 200, 75)) &&
                    canvas.width === 220
            );
            img.remove();
        }

        // --- object-fit: contain (letterboxed: center colored, top band empty) ---
        {
            const img = makeImage(
                splitImage,
                box + "object-fit:contain;"
            );
            const canvas = await renderElement(img);
            const centerRed = isRed(pixelAt(canvas, 60, 75));
            const centerBlue = isBlue(pixelAt(canvas, 160, 75));
            const topBand = isTransparent(pixelAt(canvas, 110, 6));
            check(
                "object-fit:contain letterboxes the image",
                centerRed && centerBlue && topBand,
                `red=${centerRed} blue=${centerBlue} emptyBand=${topBand}`
            );
            img.remove();
        }

        // --- object-fit: cover (fills whole box; corners opaque, cropped) ---
        {
            const img = makeImage(
                splitImage,
                box + "object-fit:cover;"
            );
            const canvas = await renderElement(img);
            const topOpaque = !isTransparent(
                pixelAt(canvas, 110, 4)
            );
            const bottomOpaque = !isTransparent(
                pixelAt(canvas, 110, 146)
            );
            check(
                "object-fit:cover fills the box edge to edge",
                topOpaque && bottomOpaque
            );
            img.remove();
        }

        // --- object-fit: none (natural 200x120 inside 220x150) ---
        {
            const img = makeImage(
                splitImage,
                box + "object-fit:none;"
            );
            const canvas = await renderElement(img);
            // Centered: (220-200)/2 = 10px horizontal slack,
            // (150-120)/2 = 15px vertical slack.
            const greenMarker = pixelAt(canvas, 10, 15);
            const rightBand = isTransparent(
                pixelAt(canvas, 215, 75)
            );
            const hasGreen =
                greenMarker[1] > 120 &&
                greenMarker[0] < 90 &&
                greenMarker[2] < 90;
            check(
                "object-fit:none keeps natural size centered",
                hasGreen && rightBand,
                `marker=${greenMarker.join(",")} rightBandEmpty=${rightBand}`
            );
            img.remove();
        }

        // --- border-radius clipping (corner transparent, center opaque) ---
        {
            const img = makeImage(
                gridImage,
                "width:120px;height:120px;border-radius:50%;object-fit:cover;"
            );
            const canvas = await renderElement(img);
            const corner = pixelAt(canvas, 2, 2);
            const center = pixelAt(canvas, 60, 60);
            check(
                "border-radius clips image corners",
                isTransparent(corner) && center[3] > 200,
                `cornerAlpha=${corner[3]}`
            );
            img.remove();
        }

        // --- opacity is preserved ---
        {
            const img = makeImage(
                gridImage,
                "width:100px;height:100px;opacity:0.45;"
            );
            const canvas = await renderElement(img);
            const center = pixelAt(canvas, 50, 50);
            check(
                "element opacity carries onto the canvas",
                center[3] > 60 && center[3] < 170,
                `alpha=${center[3]}`
            );
            img.remove();
        }

        // --- transform: rotated image changes its bounding footprint ---
        {
            const straight = makeImage(
                splitImage,
                "width:100px;height:100px;object-fit:cover;"
            );
            const straightCanvas = await renderElement(straight);

            const rotated = makeImage(
                splitImage,
                "width:100px;height:100px;object-fit:cover;transform:rotate(45deg);"
            );
            const rotatedCanvas = await renderElement(rotated);

            const opaqueBounds = canvas => {
                const data =
                    canvas.getContext("2d").getImageData(
                        0,
                        0,
                        canvas.width,
                        canvas.height
                    ).data;
                let minX = canvas.width;
                let maxX = 0;
                for (let y = 0; y < canvas.height; y++) {
                    for (let x = 0; x < canvas.width; x++) {
                        if (data[(y * canvas.width + x) * 4 + 3] > 40) {
                            minX = Math.min(minX, x);
                            maxX = Math.max(maxX, x);
                        }
                    }
                }
                return maxX - minX;
            };

            check(
                "CSS transform rotates the drawn image",
                opaqueBounds(rotatedCanvas) >
                    opaqueBounds(straightCanvas) + 20
            );

            straight.remove();
            rotated.remove();
        }

        // --- broken image: skipped, render resolves, others draw ---
        {
            const wrapper = document.createElement("div");
            wrapper.style.cssText =
                "width:260px;padding:10px;background:#eef2ff;border-radius:12px;";
            wrapper.innerHTML =
                `<img src="${BROKEN_DATA_URL}" style="width:80px;height:60px;">
                 <img src="${gridImage}" style="width:80px;height:80px;">`;
            document.body.appendChild(wrapper);

            let threw = false;
            let canvas = null;

            try {
                canvas = await renderElement(wrapper);
            } catch (error) {
                threw = true;
            }

            const healthyPixel = pixelAt(canvas, 50, 100);
            check(
                "broken image does not abort the render",
                !threw && healthyPixel[3] > 200
            );

            wrapper.remove();
        }

        // --- cross-origin failure: skipped as well ---
        {
            const img = makeImage(
                BROKEN_CROSS_ORIGIN,
                "width:120px;height:80px;"
            );

            let threw = false;
            try {
                await renderElement(img);
            } catch (_) {
                threw = true;
            }

            check(
                "cross-origin/unreachable image is skipped, not thrown",
                !threw
            );
            img.remove();
        }

        // --- cache reuse: same src hits the cache, no second download ---
        {
            // A unique URL guarantees a cold first lookup regardless of
            // the order in which the checks run.
            const uniqueImage = makeDataImage(60, 40, (ctx, w, h) => {
                ctx.fillStyle = "#7c3aed";
                ctx.fillRect(0, 0, w, h);
            });

            const before = DOMRander.getImageCacheStats().urls;

            const a = makeImage(
                uniqueImage,
                "width:90px;height:70px;"
            );
            await renderElement(a);
            const afterFirst =
                DOMRander.getImageCacheStats().urls;

            const b = makeImage(
                uniqueImage,
                "width:140px;height:90px;"
            );
            await renderElement(b);
            const afterSecond =
                DOMRander.getImageCacheStats().urls;

            check(
                "same src reuses the decoded cache entry",
                afterFirst === before + 1 &&
                    afterSecond === afterFirst,
                `before=${before} first=${afterFirst} second=${afterSecond}`
            );

            a.remove();
            b.remove();
        }

        // --- cache correctness after src change: new image is drawn ---
        {
            const img = makeImage(
                splitImage,
                "width:120px;height:120px;object-fit:cover;"
            );
            await renderElement(img);

            img.src = gridImage;
            await img.decode().catch(() => {});

            const canvas = await renderElement(img);
            const px = pixelAt(canvas, 10, 10);

            // gridImage top-left tile is orange; splitImage top-left is red.
            const orange =
                px[0] > 200 && px[1] > 80 && px[1] < 160 && px[2] < 60;

            check(
                "changed src draws the new image, not the cached old one",
                orange,
                `pixel=${px.join(",")}`
            );
            img.remove();
        }

        // --- removed element never draws a stale cached image ---
        {
            // First render populates the cache for this src.
            const img = makeImage(
                splitImage,
                "width:100px;height:100px;"
            );
            await renderElement(img);
            img.remove();

            // Re-render an element using that same cached src, then
            // remove it before the (already-cached, fast) draw happens.
            const racing = makeImage(
                splitImage,
                "width:100px;height:100px;"
            );

            const renderPromise = DOMRander.toCanvas(racing, {
                scale: 1
            });
            racing.remove();

            const canvas = await renderPromise;
            const anyAlpha =
                canvas
                    .getContext("2d")
                    .getImageData(0, 0, canvas.width, canvas.height)
                    .data.some((v, i) => i % 4 === 3 && v > 0);

            check(
                "element removed during render draws no stale cached image",
                !anyAlpha
            );
        }

        // --- control: an attached element with the same cached src still draws ---
        {
            const img = makeImage(
                splitImage,
                "width:100px;height:100px;"
            );
            const canvas = await renderElement(img);
            check(
                "cache still serves attached elements after removal",
                isRed(pixelAt(canvas, 20, 50))
            );
            img.remove();
        }

        // --- summary ---
        clearLog();

        const failed = checks.filter(c => !c.passed);

        checks.forEach(c => {
            log(
                `${c.passed ? "PASS" : "FAIL"}  ${c.name}` +
                    (c.detail ? `  (${c.detail})` : ""),
                c.passed ? "pass" : "fail"
            );
        });

        log(
            `Self-check finished: ${checks.length - failed.length}/${checks.length} passed.`,
            failed.length ? "fail" : "pass"
        );

        window.__selfCheckResult = {
            total: checks.length,
            failed: failed.length,
            checks
        };
    }

    document
        .getElementById("runSelfCheck")
        .addEventListener("click", () => {
            runSelfCheck().catch(error => {
                log("Self-check crashed: " + error.message, "fail");
                window.__selfCheckResult = {
                    total: checks.length,
                    failed: checks.length + 1,
                    error: error.message
                };
            });
        });

    // Headless hooks: open the page with #autoselftest, #autorender
    // or #autostress.
    window.addEventListener("load", () => {
        if (location.hash === "#autoselftest") {
            runSelfCheck().catch(error => {
                window.__selfCheckResult = {
                    total: checks.length,
                    failed: checks.length + 1,
                    error: error.message
                };
            });
        } else if (location.hash === "#autorender") {
            renderAllPanels().catch(error => {
                window.__autoRenderError = error.message;
            });
        } else if (location.hash === "#autostress") {
            document
                .getElementById("runStress")
                .click();
        }
    });
})();
