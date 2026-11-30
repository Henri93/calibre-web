/* Press theme for Calibre-Web: three-dimensional books, the scroll-driven stack and page motion.
 * Plain DOM code without dependencies; everything degrades to a static page without it.
 */
(function () {
    "use strict";

    var doc = document;
    var body = doc.body;
    var reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    var roomForStage = window.matchMedia("(min-height: 520px)");

    function clamp(value, min, max) {
        return Math.min(max, Math.max(min, value));
    }

    function store(key, value) {
        try {
            if (value === undefined) {
                return window.localStorage.getItem(key);
            }
            window.localStorage.setItem(key, value);
        } catch (e) { /* private mode */ }
        return null;
    }

    /* ------------------------------------------------------------ colour */

    function rgbToHsl(r, g, b) {
        r /= 255; g /= 255; b /= 255;
        var max = Math.max(r, g, b), min = Math.min(r, g, b);
        var h = 0, s = 0, l = (max + min) / 2;
        if (max !== min) {
            var d = max - min;
            s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
            if (max === r) {
                h = (g - b) / d + (g < b ? 6 : 0);
            } else if (max === g) {
                h = (b - r) / d + 2;
            } else {
                h = (r - g) / d + 4;
            }
            h *= 60;
        }
        return [h, s, l];
    }

    function hslToRgb(h, s, l) {
        var c = (1 - Math.abs(2 * l - 1)) * s;
        var x = c * (1 - Math.abs((h / 60) % 2 - 1));
        var m = l - c / 2;
        var rgb = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] :
            h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
        return rgb.map(function (v) { return Math.round((v + m) * 255); });
    }

    var canvas = null;

    /* The colour a cloth binding for this cover would have: the cover's average, pulled towards its saturated parts */
    function coverColor(img) {
        try {
            canvas = canvas || doc.createElement("canvas");
            canvas.width = 16;
            canvas.height = 24;
            var ctx = canvas.getContext("2d", {willReadFrequently: true});
            ctx.drawImage(img, 0, 0, 16, 24);
            var px = ctx.getImageData(0, 0, 16, 24).data;
            var r = 0, g = 0, b = 0, total = 0;
            for (var i = 0; i < px.length; i += 4) {
                var max = Math.max(px[i], px[i + 1], px[i + 2]);
                var min = Math.min(px[i], px[i + 1], px[i + 2]);
                var weight = 0.12 + (max - min) / 255;
                r += px[i] * weight;
                g += px[i + 1] * weight;
                b += px[i + 2] * weight;
                total += weight;
            }
            var hsl = rgbToHsl(r / total, g / total, b / total);
            return [Math.round(hsl[0]), Math.round(clamp(hsl[1] * 1.15, 0.06, 0.6) * 100),
                Math.round(clamp(hsl[2], 0.17, 0.6) * 100)];
        } catch (e) {
            return null;
        }
    }

    function paint(book, hsl) {
        book.style.setProperty("--book", "hsl(" + hsl[0] + " " + hsl[1] + "% " + hsl[2] + "%)");
        book.style.setProperty("--book-ink", hsl[2] > 54 ? "#17140f" : "#f1ebdd");
        book.pressGlow = hslToRgb(hsl[0], Math.min(hsl[1], 55) / 100, 0.3).join(", ");
        if (book.classList.contains("is-active") || book.classList.contains("press-hero-book")) {
            body.style.setProperty("--press-glow", book.pressGlow);
        }
    }

    function initBook(book) {
        if (book.pressReady) {
            return;
        }
        book.pressReady = true;
        var img = book.querySelector(".pbook-cover");
        if (!img) {
            return;
        }
        var version = (/[?&]c=([^&]+)/.exec(img.getAttribute("src") || "") || [])[1] || "";
        var key = "press.c." + book.getAttribute("data-book-id");
        var cached = (store(key) || "").split("|");
        if (cached.length === 2 && cached[0] === version) {
            paint(book, cached[1].split(",").map(Number));
            return;
        }
        var read = function () {
            var hsl = coverColor(img);
            if (hsl) {
                paint(book, hsl);
                store(key, version + "|" + hsl.join(","));
            }
        };
        if (img.complete && img.naturalWidth) {
            read();
        } else {
            img.addEventListener("load", read, {once: true});
        }
    }

    /* ------------------------------------------------- reveal and tilt */

    var revealer = "IntersectionObserver" in window ? new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
            if (entry.isIntersecting) {
                var el = entry.target;
                el.style.setProperty("--stagger", (Math.round(el.offsetLeft / 190) % 8) * 55 + "ms");
                el.classList.add("is-in");
                revealer.unobserve(el);
                // the delay is only for the entrance; hovering later must answer at once
                window.setTimeout(function () { el.style.removeProperty("--stagger"); }, 1600);
            }
        });
    }, {rootMargin: "0px 0px -6% 0px"}) : null;

    function initBooks(root) {
        Array.prototype.forEach.call(root.querySelectorAll(".pbook"), function (book) {
            initBook(book);
            if (revealer && !book.classList.contains("is-in")) {
                revealer.observe(book);
            } else if (!revealer) {
                book.classList.add("is-in");
            }
        });
    }

    /* the volume leans towards the pointer */
    function initTilt() {
        if (reduceMotion || !window.matchMedia("(hover: hover)").matches) {
            return;
        }
        var current = null;
        doc.addEventListener("pointermove", function (e) {
            var link = e.target.closest ? e.target.closest(".pbook-link") : null;
            var book = link ? link.parentNode : null;
            if (book && book.classList.contains("press-hero-book")) {
                book = null;
            }
            if (book && book.closest('[data-view="stack"]') && !book.classList.contains("is-active")) {
                book = null;
            }
            if (current && current !== book) {
                current.style.removeProperty("--tilt-x");
                current.style.removeProperty("--tilt-y");
            }
            current = book;
            if (!book) {
                return;
            }
            var box = link.getBoundingClientRect();
            var px = (e.clientX - box.left) / box.width - 0.5;
            var py = (e.clientY - box.top) / box.height - 0.5;
            book.style.setProperty("--tilt-y", (px * 22).toFixed(2) + "deg");
            book.style.setProperty("--tilt-x", (-py * 14).toFixed(2) + "deg");
        }, {passive: true});
    }

    /* ------------------------------------------------------------ stack */

    function Stack(listing) {
        var self = this;
        this.listing = listing;
        this.booksEl = listing.querySelector(".press-books");
        this.text = listing.querySelector(".press-stage-text");
        this.indexEl = listing.querySelector(".press-stage-index");
        this.totalEl = listing.querySelector(".press-stage-total");
        this.openBtn = listing.querySelector(".press-stage-open");
        this.books = [];
        this.active = -1;
        this.step = 84;
        this.reach = 13;
        this.textTimer = 0;
        this.onMore = null;

        this.onScroll = function () {
            if (self.on) {
                self.sync();
            }
        };
        window.addEventListener("scroll", this.onScroll, {passive: true});
        window.addEventListener("resize", function () {
            if (self.on) {
                self.measure();
                self.place();
            }
        });

        // On touch screens a swipe moves exactly one book. Free scrolling with momentum would fly past
        // a dozen of them, so vertical swipes on the stage are taken over instead of scrolling the page.
        var stage = listing.querySelector(".press-stage");
        var swipe = null;
        stage.addEventListener("touchstart", function (e) {
            swipe = self.on && e.touches.length === 1 ?
                {x: e.touches[0].clientX, y: e.touches[0].clientY, axis: ""} : null;
        }, {passive: true});
        stage.addEventListener("touchmove", function (e) {
            if (!swipe || !self.on) {
                return;
            }
            var dx = e.touches[0].clientX - swipe.x, dy = e.touches[0].clientY - swipe.y;
            if (!swipe.axis) {
                if (Math.abs(dx) < 8 && Math.abs(dy) < 8) {
                    return;
                }
                swipe.axis = Math.abs(dy) >= Math.abs(dx) ? "y" : "x";
            }
            if (swipe.axis === "y" && e.cancelable) {
                e.preventDefault();
            }
        }, {passive: false});
        stage.addEventListener("touchend", function (e) {
            if (swipe && swipe.axis === "y" && self.on) {
                var dy = e.changedTouches[0].clientY - swipe.y;
                if (Math.abs(dy) > 24) {
                    self.stepBy(dy < 0 ? 1 : -1);
                }
            }
            swipe = null;
        });
        stage.addEventListener("touchcancel", function () {
            swipe = null;
        });

        this.booksEl.addEventListener("click", function (e) {
            if (!self.on) {
                return;
            }
            var book = e.target.closest(".pbook");
            var index = book ? self.books.indexOf(book) : -1;
            if (index > -1 && index !== self.active) {
                e.preventDefault();
                self.go(index);
            }
        });

        doc.addEventListener("keydown", function (e) {
            if (!self.on || e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) {
                return;
            }
            var box = listing.getBoundingClientRect();
            if (box.bottom < 200 || box.top > window.innerHeight - 200) {
                return;
            }
            if (e.key === "ArrowDown" || e.key === "j") {
                e.preventDefault();
                self.go(self.active + 1);
            } else if (e.key === "ArrowUp" || e.key === "k") {
                e.preventDefault();
                self.go(self.active - 1);
            } else if (e.key === "Enter" && self.books[self.active] && !e.target.closest("a, button")) {
                self.books[self.active].querySelector(".pbook-link").click();
            }
        });
    }

    Stack.prototype.top = function () {
        var bar = parseFloat(getComputedStyle(doc.documentElement).getPropertyValue("--press-topbar-h")) || 60;
        return this.listing.getBoundingClientRect().top + window.pageYOffset - bar;
    };

    Stack.prototype.measure = function () {
        this.books = Array.prototype.slice.call(this.booksEl.querySelectorAll(".pbook"));
        this.depths = this.books.map(function (book) {
            return book.querySelector(".pbook-spine").offsetWidth || 36;
        });
        var first = this.books[0];
        this.height = first ? first.querySelector(".pbook-front").offsetHeight : 400;
        this.listing.style.setProperty("--stack-scroll", Math.max(0, this.books.length - 1) * this.step + "px");
        if (this.totalEl) {
            this.totalEl.textContent = "/ " + this.books.length;
        }
    };

    Stack.prototype.enable = function () {
        this.on = true;
        this.measure();
        this.active = -1;
        this.sync();
    };

    Stack.prototype.disable = function () {
        this.on = false;
        this.active = -1;
        this.books.forEach(function (book) {
            book.classList.remove("is-active", "is-far");
            book.style.removeProperty("z-index");
            book.style.removeProperty("--x");
            book.style.removeProperty("--y");
            book.style.removeProperty("--tilt-x");
            book.style.removeProperty("--tilt-y");
        });
        this.listing.style.removeProperty("--stack-scroll");
        body.style.removeProperty("--press-glow");
    };

    Stack.prototype.go = function (index) {
        index = clamp(index, 0, this.books.length - 1);
        window.scrollTo({top: this.top() + index * this.step, behavior: reduceMotion ? "auto" : "smooth"});
    };

    /* one book forwards or backwards; past either end the page itself moves on */
    Stack.prototype.stepBy = function (direction) {
        var self = this;
        var from = this.pending === undefined ? this.active : this.pending;
        var target = from + direction;
        window.clearTimeout(this.pendingTimer);
        if (target < 0 || target > this.books.length - 1) {
            this.pending = undefined;
            window.scrollBy({top: direction * window.innerHeight * 0.85, behavior: reduceMotion ? "auto" : "smooth"});
            return;
        }
        this.pending = target;
        this.pendingTimer = window.setTimeout(function () { self.pending = undefined; }, 700);
        this.go(target);
    };

    Stack.prototype.sync = function () {
        if (!this.books.length) {
            return;
        }
        var index = clamp(Math.round((window.pageYOffset - this.top()) / this.step), 0, this.books.length - 1);
        if (index !== this.active) {
            this.active = index;
            this.place();
            this.describe();
            if (this.onMore && index >= this.books.length - 8) {
                this.onMore();
            }
        }
    };

    /* the book in focus stands upright in the middle, the others lie stacked above and below it */
    Stack.prototype.place = function () {
        var a = this.active, books = this.books, depths = this.depths;
        var gapActive = Math.max(26, this.height * 0.1), gap = 4;
        var cursor, i, book;

        for (i = 0; i < books.length; i++) {
            book = books[i];
            var distance = Math.abs(i - a);
            book.classList.toggle("is-active", i === a);
            book.classList.toggle("is-far", distance > this.reach);
            // a book nearer to the one in focus always covers the one behind it
            book.style.zIndex = String(1000 - distance);
            if (distance <= this.reach + 3) {
                // covers of the neighbourhood are needed for their spine colour
                var img = book.querySelector(".pbook-cover");
                if (img && img.loading === "lazy") {
                    img.loading = "eager";
                }
            }
        }
        books[a].style.setProperty("--x", "0px");
        books[a].style.setProperty("--y", "0px");

        cursor = -(this.height / 2 + gapActive);
        for (i = a - 1; i >= 0; i--) {
            book = books[i];
            if (a - i <= this.reach + 1) {
                book.style.setProperty("--y", (cursor - depths[i] / 2).toFixed(1) + "px");
                cursor -= depths[i] + gap;
            } else {
                book.style.setProperty("--y", cursor.toFixed(1) + "px");
            }
            book.style.setProperty("--x", this.drift(book) + "px");
        }
        cursor = this.height / 2 + gapActive;
        for (i = a + 1; i < books.length; i++) {
            book = books[i];
            if (i - a <= this.reach + 1) {
                book.style.setProperty("--y", (cursor + depths[i] / 2).toFixed(1) + "px");
                cursor += depths[i] + gap;
            } else {
                book.style.setProperty("--y", cursor.toFixed(1) + "px");
            }
            book.style.setProperty("--x", this.drift(book) + "px");
        }
        if (books[a].pressGlow) {
            body.style.setProperty("--press-glow", books[a].pressGlow);
        }
    };

    /* a hand-made pile is never perfectly aligned */
    Stack.prototype.drift = function (book) {
        var id = parseInt(book.getAttribute("data-book-id"), 10) || 0;
        return ((id * 37) % 31) - 15;
    };

    Stack.prototype.describe = function () {
        var self = this;
        var book = this.books[this.active];
        if (!this.text || !book) {
            return;
        }
        if (this.indexEl) {
            this.indexEl.textContent = String(this.active + 1).padStart(2, "0");
        }
        var link = book.querySelector(".pbook-link");
        if (this.openBtn) {
            this.openBtn.href = link.href;
        }
        window.clearTimeout(this.textTimer);
        var fill = function () {
            var html = "";
            var meta = book.querySelector(".pbook-meta");
            var blurb = book.querySelector(".pbook-blurb");
            var read = book.querySelector(".pbook-read");
            if (meta) {
                var copy = meta.cloneNode(true);
                var author = copy.querySelector(".author");
                var title = copy.querySelector(".title");
                if (title) {
                    title.textContent = title.getAttribute("title") || title.textContent;
                }
                if (author) {
                    html += author.outerHTML;
                    author.parentNode.removeChild(author);
                }
                html += copy.innerHTML;
            }
            if (blurb) {
                html += '<p class="pbook-blurb">' + blurb.innerHTML + "</p>";
            }
            if (read) {
                html += '<p class="press-stage-readmark"><i class="bi bi-check-lg"></i> ' + read.getAttribute("title") + "</p>";
            }
            self.text.innerHTML = html;
            self.text.classList.remove("is-leaving");
            Array.prototype.forEach.call(self.text.children, function (child, n) {
                child.style.setProperty("--n", n);
            });
        };
        if (!this.text.children.length || reduceMotion) {
            fill();
        } else {
            this.text.classList.add("is-leaving");
            this.textTimer = window.setTimeout(fill, 170);
        }
    };

    /* ---------------------------------------------------- listing views */

    function initListing(listing) {
        var kind = listing.getAttribute("data-default-view");
        var key = "press.view." + kind;
        var stack = new Stack(listing);
        var section = listing.closest(".press-section") || doc;
        var buttons = section.querySelectorAll("[data-press-view]");

        function apply(view) {
            var asStack = view === "stack" && roomForStage.matches;
            listing.setAttribute("data-view", view);
            Array.prototype.forEach.call(buttons, function (button) {
                button.setAttribute("aria-pressed", String(button.getAttribute("data-press-view") === view));
            });
            body.classList.toggle("press-stack-on", asStack);
            if (asStack) {
                stack.enable();
            } else if (stack.on) {
                stack.disable();
            }
        }

        Array.prototype.forEach.call(buttons, function (button) {
            button.addEventListener("click", function () {
                var view = button.getAttribute("data-press-view");
                store(key, view);
                var top = stack.top();
                apply(view);
                if (window.pageYOffset > top) {
                    window.scrollTo(0, top);
                }
            });
        });
        // the 3D version of the current view, where WebGL is available
        var link3d = section.querySelector("[data-press-3d]");
        if (link3d) {
            try {
                link3d.hidden = !doc.createElement("canvas").getContext("webgl2");
            } catch (e) { /* stays hidden */ }
            link3d.addEventListener("click", function () {
                link3d.href = link3d.href.split("?")[0] + "?view=" + listing.getAttribute("data-view");
            });
        }
        roomForStage.addEventListener("change", function () {
            apply(listing.getAttribute("data-view"));
        });

        var wanted = store(key) || kind;
        apply(wanted === "stack" || wanted === "grid" ? wanted : kind);
        initLoader(listing, stack);
        return stack;
    }

    /* further result pages are appended while reading on */
    function initLoader(listing, stack) {
        var next = doc.querySelector(".pagination a.next");
        if (!listing.classList.contains("press-load-more") || !next || !window.fetch || !window.DOMParser) {
            return;
        }
        var url = next.href;
        var busy = false;
        var loader = doc.createElement("div");
        loader.className = "press-loader";
        loader.innerHTML = '<i style="--i:0"></i><i style="--i:1"></i><i style="--i:2"></i><i style="--i:3"></i>';
        listing.parentNode.insertBefore(loader, listing.nextSibling);
        body.classList.add("press-has-loader");

        function more() {
            if (busy || !url) {
                return;
            }
            busy = true;
            loader.classList.add("is-busy");
            fetch(url, {credentials: "same-origin"}).then(function (response) {
                if (!response.ok) {
                    throw new Error(response.status);
                }
                return response.text();
            }).then(function (html) {
                var page = new DOMParser().parseFromString(html, "text/html");
                var source = page.querySelector(".press-load-more .press-books");
                var target = listing.querySelector(".press-books");
                var added = source ? Array.prototype.slice.call(source.querySelectorAll(".pbook")) : [];
                added.forEach(function (book) {
                    target.appendChild(doc.importNode(book, true));
                });
                initBooks(target);
                var nextLink = page.querySelector(".pagination a.next");
                url = nextLink ? new URL(nextLink.getAttribute("href"), url).href : null;
                if (stack.on) {
                    stack.measure();
                    stack.place();
                }
                if (!url && sentinel) {
                    sentinel.disconnect();
                }
            }).catch(function () {
                // fall back to the plain pagination links
                url = null;
                body.classList.remove("press-has-loader");
            }).then(function () {
                busy = false;
                loader.classList.remove("is-busy");
            });
        }

        var sentinel = "IntersectionObserver" in window ? new IntersectionObserver(function (entries) {
            if (entries[0].isIntersecting && !stack.on) {
                more();
            }
        }, {rootMargin: "0px 0px 900px 0px"}) : null;
        if (sentinel) {
            sentinel.observe(loader);
        }
        stack.onMore = more;
    }

    /* ------------------------------------------------- book detail hero */

    function initHero(root) {
        var book = root.querySelector(".press-hero-book");
        if (!book || book.pressHero) {
            return;
        }
        book.pressHero = true;
        initBook(book);
        var stage = book.closest(".press-hero-stage");
        var volume = book.querySelector(".pbook-3d");
        var ry = 28, rx = 4, velocity = 0, frame = 0;
        var startX = 0, startY = 0, lastX = 0, lastY = 0, moved = false, dragging = false;

        volume.addEventListener("animationend", function () {
            volume.style.animation = "none";
        });

        function render() {
            book.style.setProperty("--ry", ry.toFixed(2) + "deg");
            book.style.setProperty("--rx", rx.toFixed(2) + "deg");
        }

        function coast() {
            velocity *= 0.94;
            ry += velocity;
            render();
            if (Math.abs(velocity) > 0.05) {
                frame = window.requestAnimationFrame(coast);
            } else {
                book.classList.remove("is-spinning");
            }
        }

        book.addEventListener("pointerdown", function (e) {
            if (e.button) {
                return;
            }
            dragging = true;
            moved = false;
            startX = lastX = e.clientX;
            startY = lastY = e.clientY;
            velocity = 0;
            window.cancelAnimationFrame(frame);
            volume.style.animation = "none";
        });

        window.addEventListener("pointermove", function (e) {
            if (!dragging) {
                return;
            }
            if (!moved && Math.abs(e.clientX - startX) + Math.abs(e.clientY - startY) < 6) {
                return;
            }
            if (!moved) {
                moved = true;
                book.classList.add("is-dragging");
                if (stage) {
                    stage.classList.add("has-turned");
                }
            }
            velocity = (e.clientX - lastX) * 0.55;
            ry += velocity;
            rx = clamp(rx - (e.clientY - lastY) * 0.25, -24, 24);
            lastX = e.clientX;
            lastY = e.clientY;
            render();
        }, {passive: true});

        function release() {
            if (!dragging) {
                return;
            }
            dragging = false;
            book.classList.remove("is-dragging");
            if (moved && !reduceMotion) {
                book.classList.add("is-spinning");
                frame = window.requestAnimationFrame(coast);
            }
        }
        window.addEventListener("pointerup", release);
        window.addEventListener("pointercancel", release);

        // a turn of the book is not a click on its cover
        book.addEventListener("click", function (e) {
            if (moved) {
                e.preventDefault();
                e.stopPropagation();
                moved = false;
            }
        }, true);

        book.setAttribute("tabindex", "0");
        book.addEventListener("keydown", function (e) {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                e.preventDefault();
                ry += e.key === "ArrowLeft" ? -30 : 30;
                render();
                if (stage) {
                    stage.classList.add("has-turned");
                }
            }
        });

        Array.prototype.forEach.call(root.querySelectorAll(".press-hero-copy > *"), function (child, n) {
            child.style.setProperty("--n", n);
        });
    }

    /* ----------------------------------------- travelling between pages */

    function initTravel() {
        // the opened book is the one that grows into the detail page, and shrinks back on return
        doc.addEventListener("click", function (e) {
            var link = e.target.closest ? e.target.closest("a.pbook-link, .pbook-meta a, .press-stage-open") : null;
            if (!link || e.defaultPrevented) {
                return;
            }
            var book = link.closest(".pbook");
            if (!book) {
                var listing = link.closest(".press-listing");
                book = listing ? listing.querySelector(".pbook.is-active") : null;
            }
            if (!book || /\/(author|series|category|publisher)\//.test(link.getAttribute("href") || "")) {
                return;
            }
            Array.prototype.forEach.call(doc.querySelectorAll(".pbook"), function (other) {
                other.style.viewTransitionName = "";
            });
            book.style.viewTransitionName = "press-book";
            try {
                window.sessionStorage.setItem("press.last", book.getAttribute("data-book-id"));
            } catch (err) { /* ignore */ }
        });

        if (!doc.querySelector(".press-hero-book")) {
            var last = null;
            try {
                last = window.sessionStorage.getItem("press.last");
                window.sessionStorage.removeItem("press.last");
            } catch (err) { /* ignore */ }
            var back = last ? doc.querySelector('.press-listing .pbook[data-book-id="' + last + '"]') : null;
            if (back) {
                back.style.viewTransitionName = "press-book";
                window.setTimeout(function () { back.style.viewTransitionName = ""; }, 1500);
            }
        }
    }

    /* ---------------------------------------------------------- chrome */

    function initChrome() {
        var onScroll = function () {
            body.classList.toggle("press-scrolled", window.pageYOffset > 8);
        };
        window.addEventListener("scroll", onScroll, {passive: true});
        onScroll();

        Array.prototype.forEach.call(doc.querySelectorAll("#scnd-nav > li"), function (item, i) {
            item.style.setProperty("--i", i);
        });

        // book links of stock templates open the page rather than the legacy modal
        Array.prototype.forEach.call(doc.querySelectorAll('a[data-bs-target="#bookDetailsModal"]'), function (link) {
            link.removeAttribute("data-bs-toggle");
            link.removeAttribute("data-bs-target");
        });

        // the stock script focuses a filled search field; on touch screens that only pops up the keyboard
        if (window.matchMedia("(pointer: coarse)").matches) {
            window.setTimeout(function () {
                var field = doc.getElementById("query");
                if (field && doc.activeElement === field) {
                    field.blur();
                }
            }, 0);
        }

        // confirmations fade away by themselves, errors stay until the next page
        window.setTimeout(function () {
            Array.prototype.forEach.call(doc.querySelectorAll("#flash_success, #flash_info"), function (alert) {
                var row = alert.closest(".row-fluid");
                if (row) {
                    row.classList.add("is-leaving");
                    window.setTimeout(function () { row.style.display = "none"; }, 600);
                }
            });
        }, 5000);

        // "/" jumps to the search field
        doc.addEventListener("keydown", function (e) {
            if (e.key === "/" && !e.metaKey && !e.ctrlKey && !/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) &&
                !e.target.isContentEditable) {
                var query = doc.getElementById("query");
                if (query) {
                    e.preventDefault();
                    query.focus();
                    query.select();
                }
            }
        });

        // the stock series grid is positioned by isotope before its covers have a size
        window.addEventListener("load", function () {
            var $ = window.jQuery;
            if ($ && $.fn.isotope && $("#list.row").length) {
                $("#list.row").isotope("layout");
            }
        });

        // content that is loaded into the legacy modal still gets its book
        var modal = doc.getElementById("bookDetailsModal");
        if (modal && "MutationObserver" in window) {
            new MutationObserver(function () {
                initHero(modal);
            }).observe(modal.querySelector(".modal-body"), {childList: true});
        }
    }

    function init() {
        initChrome();
        initBooks(doc);
        initTilt();
        Array.prototype.forEach.call(doc.querySelectorAll(".press-listing"), initListing);
        initHero(doc);
        initTravel();
    }

    if (doc.readyState === "loading") {
        doc.addEventListener("DOMContentLoaded", init);
    } else {
        init();
    }
})();
