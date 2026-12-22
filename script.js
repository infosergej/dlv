    // Inicializacija
    const map = L.map('map').setView([54.6872, 25.2797], 11);

    // Šaltinius galima perjungti be kodo keitimo: ?tiles=carto
    const TILE_SOURCES = {
        osm: {
            url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
            options: {
                maxZoom: 19,
                referrerPolicy: 'strict-origin-when-cross-origin',
                attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors'
                    + '<span class="attribution-extra"> · '
                    + '<a href="https://www.openstreetmap.org/fixthemap" target="_blank" rel="noopener">Klaida žemėlapyje?</a></span>'
            }
        },
        carto: {
            url: 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png',
            options: {
                maxZoom: 20,
                subdomains: 'abcd',
                referrerPolicy: 'strict-origin-when-cross-origin',
                attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors &copy; '
                    + '<a href="https://carto.com/attributions" target="_blank" rel="noopener">CARTO</a>'
            }
        }
    };

    const requestedTiles = new URLSearchParams(window.location.search).get('tiles');
    const tileSourceKey = Object.prototype.hasOwnProperty.call(TILE_SOURCES, requestedTiles) ? requestedTiles : 'osm';
    const tileSource = TILE_SOURCES[tileSourceKey];

    const tileLayer = L.tileLayer(tileSource.url, tileSource.options).addTo(map);

    let tileLoaded = false;
    let tileFailures = 0;

    tileLayer.on('tileload', () => {
        tileLoaded = true;
        if (window.location.protocol !== 'file:') hideMapWarning();
    });

    tileLayer.on('tileerror', () => {
        tileFailures++;
        if (tileLoaded || tileFailures < 3 || window.location.protocol === 'file:') return;

        if (tileSourceKey === 'osm') {
            showMapWarning('Nepavyko įkelti žemėlapio plytelių. OpenStreetMap blokuoja programas be '
                + '<code>Referer</code> antraštės arba viršijančias jų naudojimo taisykles. '
                + 'Atidarykite programą per <code>http(s)</code>, o jei klaida išlieka — žr. '
                + '<a href="https://osm.wiki/Blocked" target="_blank" rel="noopener">osm.wiki/Blocked</a>. '
                + 'Laikinai galima perjungti plyteles: <a href="?tiles=carto">?tiles=carto</a>.');
        } else {
            showMapWarning('Nepavyko įkelti žemėlapio plytelių. Patikrinkite interneto ryšį arba grįžkite prie '
                + '<a href="?tiles=osm">OpenStreetMap</a> plytelių.');
        }
    });

    // Atidarius failą tiesiogiai (file://) Referer neegzistuoja, todėl OSM plytelės bus blokuojamos
    if (window.location.protocol === 'file:') {
        showMapWarning('Programa atidaryta kaip failas (<code>file://</code>). Žemėlapio plytelės ir PWA veikia tik per '
            + '<code>http(s)</code>. Paleiskite <code>npx serve .</code> arba <code>python -m http.server</code> '
            + 'ir atidarykite <code>http://localhost:8000</code>.');
    }

    function showMapWarning(message) {
        const box = document.getElementById('map-warning');
        const text = document.getElementById('map-warning-text');
        if (!box || !text) return;
        text.innerHTML = message;
        box.hidden = false;
    }

    function hideMapWarning() {
        const box = document.getElementById('map-warning');
        if (box) box.hidden = true;
    }

    // Если пользователь сам сдвинул карту — не тянем её обратно за машиной
    map.on('dragstart', () => { followUser = false; });

    // Kai telefone atidarytas popup – laikinai paslepiame žemėlapio valdiklius
    map.on('popupopen', () => document.body.classList.add('map-popup-open'));
    map.on('popupclose', () => document.body.classList.remove('map-popup-open'));

    // --- Būsena ---
    const markersGroup = L.layerGroup().addTo(map);
    let routeLineLayer = null;         // Sudaryto maršruto linija (HeiGIT)
    let routeRequestId = 0;            // Apsauga nuo pasenusių atsakymų
    let routeRebuildTimer = null;
    let isOptimizing = false;
    let isImporting = false;
    let searchTimeout = null;
    let startPoint = null;
    let endPoint = null;           // Nebūtina maršruto pabaiga { title, lat, lng }
    const PLACE_SEPARATOR = ' · ';   // „Pavadinimas · adresas“
    const GPS_START_TITLE = 'Mano vieta (GPS)';
    const STOP_MS = 5 * 60 * 1000;   // Vidutinis sustojimas viename adrese – 5 min.
    const ORS_TIMEOUT_MS = 15000;    // Silpnas ryšys neturi laikyti užklausos amžinai
    const ROUTE_RETRY_MS = 30000;
    let routeRetryTimer = null;      // Veikia, kol maršrutas laukia ryšio
    let routeSchedule = null;        // Apytiksliai atvykimo laikai, žr. planSchedule()
    let isRouteCurrentlyBuilt = false;
    let gpsState = 0;              // 0 – išjungta, 1 – vieta nustatyta, 2 – LIVE sekimas
    let gpsWatchId = null;
    let userLocationMarker = null;
    let accuracyCircle = null;
    let followUser = true;         // Ar žemėlapis seka automobilį
    let lastGpsPosition = null;    // Paskutinė LIVE pozicija { lat, lng, at }
    let searchAbortController = null;
    let toastTimer = null;

    const STORAGE_KEY = 'adpakas_route_data';
    const MAX_GOOGLE_WAYPOINTS = 9; // Google Maps priima ne daugiau 9 tarpinių taškų

    // Adresų paieška: Photon (fuzzy, be rakto) + Nominatim (atsarginis variantas)
    const PHOTON_SEARCH_URL = 'https://photon.komoot.io/api/';
    const NOMINATIM_SEARCH_URL = 'https://nominatim.openstreetmap.org/search';
    const VILNIUS_BBOX = '24.95,54.53,25.55,54.86';   // Vilniaus miestas su priemiesčiais
    const LITHUANIA_BBOX = '20.9,53.8,26.9,56.5';
    const SEARCH_DEBOUNCE_MS = 350;
    const NOMINATIM_MIN_INTERVAL = 1100; // Nominatim politika: 1 užklausa per sekundę
    const PHOTON_TIMEOUT_MS = 4000;
    const MAX_SUGGESTIONS = 7;
    let lastNominatimRequestAt = 0;

    // HeiGIT (openrouteservice): maršrutai ir adresų eiliškumo optimizavimas
    // api.openrouteservice.org išjungtas 2026-11 – naudojame api.heigit.org
    const ORS_DIRECTIONS_URL = 'https://api.heigit.org/openrouteservice/v2/directions';
    const ORS_OPTIMIZATION_URL = 'https://api.heigit.org/vroom/v0';
    const ORS_PROFILE = 'driving-car';
    const ORS_KEY_STORAGE = 'adpakas_ors_api_key';

    const ICON_CHECK = '<svg class="icon icon-sm" aria-hidden="true"><use href="#i-check"></use></svg>';
    const ICON_FLAG = '<svg class="icon icon-sm" aria-hidden="true"><use href="#i-flag"></use></svg>';

    // --- Вспомогательные функции ---

    // Экранирование пользовательских данных перед вставкой в HTML
    function escapeHtml(value) {
        return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;'
        }[ch]));
    }

    // Приводит значение к конечному числу или возвращает null
    function toFiniteNumber(value) {
        if (value === null || value === undefined || value === '') return null;
        const num = typeof value === 'number' ? value : parseFloat(value);
        return Number.isFinite(num) ? num : null;
    }

    // --- Bendros pagalbinės funkcijos ---

    function createNumberIcon(label, extraClass = '') {
        return L.divIcon({
            className: `number-marker${extraClass ? ` ${extraClass}` : ''}`,
            html: label,
            iconSize: [30, 30],
            iconAnchor: [15, 15],
            popupAnchor: [0, -18]
        });
    }

    // Popup plotis prisitaiko prie ekrano, kad neišliptų už krašto
    function popupOptions() {
        const narrow = window.innerWidth <= 768;
        return {
            maxWidth: Math.max(200, Math.min(300, window.innerWidth - 48)),
            autoPanPaddingTopLeft: [16, narrow ? 16 : 64],
            autoPanPaddingBottomRight: [16, 16]
        };
    }

    function navigationUrl(lat, lng) {
        return `https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=${lat},${lng}`;
    }

    function showToast(message, duration = 2800) {
        const toast = document.getElementById('toast');
        if (!toast) return;
        toast.textContent = message;
        toast.hidden = false;
        // Leidžiame naršyklei pritaikyti hidden=false prieš animaciją
        requestAnimationFrame(() => toast.classList.add('is-visible'));
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => {
            toast.classList.remove('is-visible');
            toastTimer = setTimeout(() => { toast.hidden = true; }, 250);
        }, duration);
    }

    // --- Adresų sąrašas (DOM yra vienintelis duomenų šaltinis) ---

    // Įstaigos pavadinimas – pagrindinėje eilutėje, adresas – mažesnėje po juo
    function titleHtml(title) {
        const text = String(title || '');
        const index = text.indexOf(PLACE_SEPARATOR);
        if (index === -1) return escapeHtml(text);
        return `<span class="place-name">${escapeHtml(text.slice(0, index))}</span>`
            + `<span class="place-address">${escapeHtml(text.slice(index + PLACE_SEPARATOR.length))}</span>`;
    }

    function getItems() {
        return Array.from(document.querySelectorAll('#address-list .address-item'));
    }

    function isItemDone(item) {
        return item.dataset.done === '1';
    }

    function pendingItems() {
        return getItems().filter((item) => !isItemDone(item));
    }

    function itemPoint(item) {
        return {
            title: item.dataset.title,
            lat: parseFloat(item.dataset.lat),
            lng: parseFloat(item.dataset.lng)
        };
    }

    function createAddressListItem(title, lat, lng, done = false, doneAt = null) {
        const li = document.createElement('li');
        li.className = 'address-item';
        li.dataset.lat = lat;
        li.dataset.lng = lng;
        li.dataset.title = title;
        li.dataset.done = done ? '1' : '0';
        if (done && doneAt) li.dataset.doneAt = String(doneAt);

        li.innerHTML = `
            <div class="drag-handle" aria-hidden="true"><svg class="icon icon-sm"><use href="#i-grip"></use></svg></div>
            <span class="address-num" aria-hidden="true"></span>
            <div class="address-content">
                <div class="address-title">${titleHtml(title)}</div>
                <div class="address-status"></div>
            </div>
            <div class="address-actions">
                <select class="position-select" onchange="changePosition(this)" title="Pozicija maršrute" aria-label="Pozicija maršrute"></select>
                <button class="done-btn" type="button" onclick="toggleDone(this)"><svg class="icon icon-sm" aria-hidden="true"><use href="#i-check"></use></svg></button>
                <button class="delete-btn" type="button" onclick="deleteItem(this)" title="Pašalinti adresą" aria-label="Pašalinti adresą"><svg class="icon icon-sm" aria-hidden="true"><use href="#i-trash"></use></svg></button>
            </div>
        `;
        return li;
    }

    function isDuplicateAddress(lat, lng) {
        return getItems().some((item) => {
            return Math.abs(parseFloat(item.dataset.lat) - lat) < 0.00005
                && Math.abs(parseFloat(item.dataset.lng) - lng) < 0.00005;
        });
    }

    // Iš kur skaičiuojamas maršrutas: LIVE GPS → paskutinis pristatytas adresas → startas
    function routeOrigin() {
        if (gpsState === 2 && lastGpsPosition && Date.now() - lastGpsPosition.at < 120000) {
            return { lat: lastGpsPosition.lat, lng: lastGpsPosition.lng, label: 'Mano vieta (GPS)' };
        }

        const delivered = getItems()
            .filter(isItemDone)
            .sort((a, b) => Number(a.dataset.doneAt || 0) - Number(b.dataset.doneAt || 0));
        if (delivered.length) {
            const last = itemPoint(delivered[delivered.length - 1]);
            return {
                lat: last.lat,
                lng: last.lng,
                label: last.title,
                // Išvykta tada, kai adresas pažymėtas kaip pristatytas
                departAt: Number(delivered[delivered.length - 1].dataset.doneAt) || null
            };
        }

        if (startPoint) return { lat: startPoint.lat, lng: startPoint.lng, label: startPoint.title };
        return null;
    }

    function getCurrentPositionOnce() {
        return new Promise((resolve, reject) => {
            if (!navigator.geolocation) {
                reject(new Error('GPS nepalaikomas'));
                return;
            }
            navigator.geolocation.getCurrentPosition(resolve, reject, {
                enableHighAccuracy: true,
                timeout: 12000,
                maximumAge: 30000
            });
        });
    }

    // Kai startas nenurodytas – GPS vieta paimama VIENĄ kartą ir išsaugoma kaip startas.
    // Vėliau maršrutas perskaičiuojamas nuo jos, GPS iš naujo nebejungiamas.
    async function resolveRouteOrigin() {
        if (!startPoint) {
            try {
                const live = gpsState === 2 && lastGpsPosition && Date.now() - lastGpsPosition.at < 120000;
                const point = live ? lastGpsPosition : await getCurrentPositionOnce().then((position) => ({
                    lat: position.coords.latitude,
                    lng: position.coords.longitude
                }));
                applyStartPoint(GPS_START_TITLE, point.lat, point.lng);
                renderMarkers();
                saveDataToLocalStorage();
                showToast('Startas – jūsų dabartinė vieta (GPS)', 2500);
            } catch (error) {
                console.warn('[GPS] Nepavyko nustatyti vietos:', error);
                // Toliau – paskutinis pristatytas adresas
            }
        }
        return routeOrigin();
    }

    function updateListState() {
        const items = getItems();
        const total = items.length;
        const pending = items.filter((item) => !isItemDone(item));
        const doneCount = total - pending.length;
        const nextItem = pending[0] || null;

        // Eilutės: numeris, būsena, pozicijos pasirinkimas
        items.forEach((item, index) => {
            const done = isItemDone(item);
            const isNext = item === nextItem;
            item.classList.toggle('is-done', done);
            item.classList.toggle('is-next', isNext && (isRouteCurrentlyBuilt || doneCount > 0));
            item.querySelector('.address-num').textContent = String(index + 1);

            const doneBtn = item.querySelector('.done-btn');
            const doneLabel = done ? 'Grąžinti į nepristatytus' : 'Pažymėti kaip pristatytą';
            doneBtn.title = doneLabel;
            doneBtn.setAttribute('aria-label', doneLabel);
            doneBtn.setAttribute('aria-pressed', String(done));

            const select = item.querySelector('.position-select');
            select.textContent = '';
            for (let i = 1; i <= total; i++) {
                const opt = document.createElement('option');
                opt.value = i;
                opt.textContent = i;
                if (i === index + 1) opt.selected = true;
                select.appendChild(opt);
            }
        });

        updateEtas();

        // Progresas
        document.getElementById('progress-done').textContent = String(doneCount);
        document.getElementById('progress-total').textContent = String(total);
        document.getElementById('progress-fill').style.width = total ? `${(doneCount / total) * 100}%` : '0%';
        document.getElementById('progress').classList.toggle('is-complete', total > 0 && doneCount === total);

        // Kitas adresas
        const nextCard = document.getElementById('next-stop');
        const showNext = Boolean(nextItem) && (isRouteCurrentlyBuilt || doneCount > 0);
        nextCard.hidden = !showNext;
        if (showNext) {
            document.getElementById('next-stop-num').textContent = String(items.indexOf(nextItem) + 1);
            document.getElementById('next-stop-title').innerHTML = titleHtml(nextItem.dataset.title);
        }

        // Mygtukai
        // Starto nėra – bus naudojama GPS vieta, todėl pakanka bent vieno adreso
        const canBuild = pending.length >= 1;
        const routeBtn = document.getElementById('route-btn');
        routeBtn.disabled = !canBuild || isOptimizing;
        routeBtn.querySelector('.btn-text').textContent = isRouteCurrentlyBuilt ? 'Perskaičiuoti maršrutą' : 'Sukurti maršrutą';

        const optimizeBtn = document.getElementById('optimize-btn');
        optimizeBtn.hidden = pending.length < 2;
        optimizeBtn.disabled = isOptimizing;

        document.getElementById('gmaps-route-btn').hidden = pending.length < 1;
        document.getElementById('new-route-btn').disabled = total === 0 || isOptimizing;

        const hint = document.getElementById('start-hint');
        if (hint) hint.hidden = Boolean(startPoint) || total === 0;
    }

    // --- Atvykimo laikai ---

    // Važiavimo laikas (s) tarp gretimų taškų. Jei HeiGIT atkarpų negrąžino,
    // bendras laikas padalijamas proporcingai atstumui tiesia linija.
    function legDurations(feature, coordinates) {
        const legCount = coordinates.length - 1;
        const properties = feature.properties || {};
        if (Array.isArray(properties.segments) && properties.segments.length === legCount) {
            return properties.segments.map((segment) => Number(segment.duration) || 0);
        }

        const total = Number(properties.summary && properties.summary.duration) || 0;
        const distances = [];
        for (let i = 0; i < legCount; i++) {
            const [fromLng, fromLat] = coordinates[i];
            const [toLng, toLat] = coordinates[i + 1];
            distances.push(distanceKm({ lat: fromLat, lng: fromLng }, { lat: toLat, lng: toLng }));
        }
        const sum = distances.reduce((a, b) => a + b, 0);
        return distances.map((distance) => (sum ? total * distance / sum : 0));
    }

    // Atvykimas = išvykimas + važiavimas + po 5 min. kiekviename ankstesniame adrese
    function planSchedule(items, legs, end, departAt) {
        const now = Date.now();
        const firstLeg = legs[0] * 1000;
        const departure = departAt && departAt <= now && departAt + firstLeg >= now ? departAt : now;

        let time = departure;
        const arrivals = new Map();
        items.forEach((item, index) => {
            time += legs[index] * 1000;
            arrivals.set(item, time);
            time += STOP_MS;
        });
        if (end) time += legs[items.length] * 1000;

        return { items, legs, end, arrivals, finishAt: time, firstAt: departure + firstLeg, totalMs: time - departure };
    }

    // Be ryšio: jei tik pristatyti pirmieji adresai, likusių laikai perskaičiuojami
    // iš jau turimų atkarpų. Pakeitus tvarką ar adresus laikų nerodome – jie būtų neteisingi.
    function replanOffline(items, end, departAt) {
        const plan = routeSchedule;
        if (!plan) return null;
        const skipped = plan.items.length - items.length;
        const sameRoute = skipped >= 0 && plan.end === end
            && items.every((item, index) => item === plan.items[index + skipped]);
        if (!sameRoute) return null;
        return skipped ? planSchedule(items, plan.legs.slice(skipped), end, departAt) : plan;
    }

    // Vėluojant visi laikai pasislenka: kitas adresas negali būti praeityje
    function scheduleDelay() {
        return routeSchedule ? Math.max(0, Date.now() - routeSchedule.firstAt) : 0;
    }

    function formatClock(timestamp) {
        const date = new Date(timestamp);
        return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
    }

    function etaText(item) {
        const arrival = routeSchedule && !isItemDone(item) ? routeSchedule.arrivals.get(item) : null;
        return arrival ? `≈ ${formatClock(arrival + scheduleDelay())}` : '';
    }

    function updateEtas() {
        getItems().forEach((item) => {
            const status = item.querySelector('.address-status');
            const next = item.classList.contains('is-next') ? 'Kitas adresas' : '';
            status.textContent = isItemDone(item) ? 'Pristatyta' : [next, etaText(item)].filter(Boolean).join(' · ');
        });

        const next = pendingItems()[0];
        document.getElementById('next-stop-eta').textContent = next ? etaText(next) : '';

        const finish = routeSchedule ? formatClock(routeSchedule.finishAt + scheduleDelay()) : '';
        document.getElementById('end-point-eta').textContent = finish && routeSchedule.end ? `≈ ${finish}` : '';
        const summaryFinish = document.getElementById('route-summary-finish');
        if (summaryFinish) summaryFinish.textContent = finish;
    }

    setInterval(updateEtas, 30000);
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) updateEtas();
    });

    // Žymekliai žemėlapyje: startas + visi adresai (pristatyti – pilki)
    function renderMarkers() {
        markersGroup.clearLayers();

        if (startPoint) {
            const startPopup = `
                <div class="info-popup">
                    <div class="info-popup__eyebrow">Maršruto pradžia</div>
                    <div class="info-popup__title">${titleHtml(startPoint.title)}</div>
                    <a class="info-popup__btn" href="${navigationUrl(startPoint.lat, startPoint.lng)}" target="_blank" rel="noopener">Navigacija</a>
                </div>
            `;
            L.marker([startPoint.lat, startPoint.lng], { icon: createNumberIcon('S', 'start-marker'), zIndexOffset: 200 })
                .addTo(markersGroup)
                .bindPopup(startPopup, popupOptions());
        }

        if (endPoint) {
            const endPopup = `
                <div class="info-popup">
                    <div class="info-popup__eyebrow">Maršruto pabaiga</div>
                    <div class="info-popup__title">${titleHtml(endPoint.title)}</div>
                    <a class="info-popup__btn" href="${navigationUrl(endPoint.lat, endPoint.lng)}" target="_blank" rel="noopener">Navigacija</a>
                </div>
            `;
            L.marker([endPoint.lat, endPoint.lng], { icon: createNumberIcon(ICON_FLAG, 'end-marker'), zIndexOffset: 190 })
                .addTo(markersGroup)
                .bindPopup(endPopup, popupOptions());
        }

        const items = getItems();
        const nextItem = pendingItems()[0] || null;

        items.forEach((item, index) => {
            const { title, lat, lng } = itemPoint(item);
            const done = isItemDone(item);
            const isNext = item === nextItem;
            const extraClass = done ? 'is-done' : (isNext ? 'is-next' : '');
            const label = done ? ICON_CHECK : String(index + 1);

            // Funkcija – kad atidarius būtų rodomas naujausias atvykimo laikas
            const popup = () => `
                <div class="info-popup">
                    <div class="info-popup__eyebrow">Gavėjas ${index + 1}${done ? ' · pristatyta' : (isNext ? ' · kitas' : '')}${etaText(item) ? ` · ${etaText(item)}` : ''}</div>
                    <div class="info-popup__title">${titleHtml(title)}</div>
                    <div class="info-popup__actions">
                        <a class="info-popup__btn" href="${navigationUrl(lat, lng)}" target="_blank" rel="noopener">Navigacija</a>
                        <button class="info-popup__btn info-popup__btn--done" type="button" onclick="toggleDoneByIndex(${index})">${done ? 'Grąžinti' : 'Pristatyta'}</button>
                    </div>
                    <button class="info-popup__link" type="button" onclick="deleteItemByIndex(${index})">Pašalinti adresą</button>
                </div>
            `;

            L.marker([lat, lng], {
                icon: createNumberIcon(label, extraClass),
                zIndexOffset: isNext ? 1000 : (done ? -500 : 0)
            }).addTo(markersGroup).bindPopup(popup, popupOptions());
        });
    }

    function fitMapToPoints() {
        const points = getItems().map((item) => [parseFloat(item.dataset.lat), parseFloat(item.dataset.lng)]);
        if (startPoint) points.push([startPoint.lat, startPoint.lng]);
        if (endPoint) points.push([endPoint.lat, endPoint.lng]);
        if (!points.length) return;
        if (points.length === 1) {
            map.setView(points[0], 15);
            return;
        }
        map.fitBounds(L.latLngBounds(points), { padding: [40, 40], maxZoom: 15 });
    }

    // Po bet kokio sąrašo pakeitimo: perpiešiame, išsaugome, o jei maršrutas
    // jau buvo sudarytas – perskaičiuojame jį (su nedideliu delsimu)
    function afterListChange() {
        updateListState();
        renderMarkers();

        if (isRouteCurrentlyBuilt) {
            if (!pendingItems().length) {
                clearRouteDrawing();
                updateListState();
                if (getItems().length) showRouteSummaryMessage('Visi adresai pristatyti!');
            } else {
                scheduleRouteRebuild();
            }
        }
        saveDataToLocalStorage();
    }

    // Dingus ryšiui bandome vėl: kas 30 s, atsiradus internetui ir grįžus į programą
    function waitForConnection() {
        if (routeRetryTimer === null) routeRetryTimer = setInterval(retryRoute, ROUTE_RETRY_MS);
    }

    function stopWaitingForConnection() {
        clearInterval(routeRetryTimer);
        routeRetryTimer = null;
    }

    function retryRoute() {
        if (routeRetryTimer === null || document.hidden || isOptimizing) return;
        if (!pendingItems().length || !getOrsKey()) {
            stopWaitingForConnection();
            return;
        }
        buildFinalRoute(false);
    }

    window.addEventListener('online', retryRoute);
    document.addEventListener('visibilitychange', retryRoute);

    function scheduleRouteRebuild() {
        clearTimeout(routeRebuildTimer);
        routeRebuildTimer = setTimeout(() => buildFinalRoute(false), 500);
    }

    function addAddressToList(title, lat, lng, { silent = false } = {}) {
        if (isDuplicateAddress(lat, lng)) {
            if (silent) return 'duplicate';
            if (!confirm('Šis adresas jau yra sąraše. Pridėti dar kartą?')) return 'skipped';
        }

        document.getElementById('address-list').appendChild(createAddressListItem(title, lat, lng));
        afterListChange();

        if (!silent) {
            fitMapToPoints();
            // Paskutinis pridėtas adresas matomas sąraše
            const last = getItems().pop();
            if (last) last.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
        return 'added';
    }

    // Startas be žemėlapio judinimo ir maršruto perskaičiavimo
    function applyStartPoint(title, lat, lng) {
        startPoint = { title, lat, lng };
        document.getElementById('start-point-text').innerHTML = titleHtml(title);
        document.getElementById('start-point-display').hidden = false;
        document.querySelector('.start-input-box').hidden = true;
        updateListState();
    }

    function setStartPoint(title, lat, lng) {
        applyStartPoint(title, lat, lng);
        map.setView([lat, lng], 14);
        afterListChange();
    }

    function clearStartPoint() {
        startPoint = null;
        document.getElementById('start-point-display').hidden = true;
        document.getElementById('start-point-text').textContent = '';
        document.querySelector('.start-input-box').hidden = false;
    }

    function deleteStartPoint() {
        if (!confirm('Pašalinti starto vietą?')) return;

        clearStartPoint();
        if (gpsState === 1) resetGpsButton();

        afterListChange();
    }

    // --- Maršruto pabaiga (nebūtina) ---

    function applyEndPoint(point) {
        endPoint = point;
        document.getElementById('end-point-text').innerHTML = point ? titleHtml(point.title) : '';
        document.getElementById('end-point-nav').href = point ? navigationUrl(point.lat, point.lng) : '#';
        document.getElementById('end-point-display').hidden = !point;
        document.getElementById('add-end-btn').hidden = Boolean(point);
        document.getElementById('end-input-box').hidden = true;
    }

    function openEndInput() {
        document.getElementById('add-end-btn').hidden = true;
        document.getElementById('end-input-box').hidden = false;
        document.getElementById('end-input').focus();
    }

    // Nieko neįvedus laukas vėl pasislepia
    function closeEndInputIfEmpty() {
        if (endPoint || document.getElementById('end-input').value.trim()) return;
        document.getElementById('end-input-box').hidden = true;
        document.getElementById('add-end-btn').hidden = false;
    }

    function setEndPoint(title, lat, lng) {
        const wasBuilt = isRouteCurrentlyBuilt;
        applyEndPoint({ title, lat, lng });
        afterListChange();
        fitMapToPoints();
        // Maršrutas jau sudarytas – iškart perdėliojame adresus pagal naują pabaigą
        if (wasBuilt && pendingItems().length) createRoute();
    }

    function deleteEndPoint() {
        if (!confirm('Pašalinti maršruto pabaigą?')) return;
        applyEndPoint(null);
        afterListChange();
    }

    function changePosition(selectElement) {
        const itemToMove = selectElement.closest('.address-item');
        const targetPosition = parseInt(selectElement.value, 10) - 1;
        const listContainer = document.getElementById('address-list');

        listContainer.removeChild(itemToMove);
        const currentItems = getItems();
        if (targetPosition >= currentItems.length) listContainer.appendChild(itemToMove);
        else listContainer.insertBefore(itemToMove, currentItems[targetPosition]);

        afterListChange();
    }

    function removeItem(item) {
        if (!item) return;
        if (!confirm('Pašalinti šį adresą iš maršruto?')) return;
        item.remove();
        afterListChange();
    }

    function deleteItem(buttonElement) {
        removeItem(buttonElement.closest('.address-item'));
    }

    function deleteItemByIndex(index) {
        map.closePopup();
        removeItem(getItems()[index]);
    }

    function setItemDone(item, done) {
        if (!item) return;
        item.dataset.done = done ? '1' : '0';
        if (done) item.dataset.doneAt = String(Date.now());
        else delete item.dataset.doneAt;
        afterListChange();

        if (done) {
            const left = pendingItems().length;
            showToast(left ? `Pristatyta. Liko: ${left}` : 'Visi adresai pristatyti!');
        }
    }

    function toggleDone(buttonElement) {
        const item = buttonElement.closest('.address-item');
        setItemDone(item, !isItemDone(item));
    }

    function toggleDoneByIndex(index) {
        map.closePopup();
        const item = getItems()[index];
        if (item) setItemDone(item, !isItemDone(item));
    }

    // --- Kitas adresas ---

    function navigateToNext() {
        const next = pendingItems()[0];
        if (!next) return;
        const { lat, lng } = itemPoint(next);
        window.open(navigationUrl(lat, lng), '_blank', 'noopener');
    }

    function markNextDone() {
        const next = pendingItems()[0];
        if (next) setItemDone(next, true);
    }

    function focusNextOnMap() {
        const next = pendingItems()[0];
        if (!next) return;
        const { lat, lng } = itemPoint(next);
        map.setView([lat, lng], 16);
    }

    // --- Naujas maršrutas ---

    function startNewRoute() {
        if (!getItems().length) return;
        // GPS vieta (automatinė ar paimta mygtuku) galioja tik vienam maršrutui
        const keepStart = startPoint && ![GPS_START_TITLE, 'Mano vieta'].includes(startPoint.title);
        const message = keepStart
            ? 'Pradėti naują maršrutą? Visi adresai bus pašalinti, starto vieta liks.'
            : 'Pradėti naują maršrutą? Visi adresai bus pašalinti.';
        if (!confirm(message)) return;

        clearRouteDrawing();
        document.getElementById('address-list').textContent = '';
        if (!keepStart) {
            clearStartPoint();
            if (gpsState === 1) resetGpsButton();
        }
        afterListChange();
        if (startPoint) map.setView([startPoint.lat, startPoint.lng], 13);
        showToast('Naujas maršrutas. Įveskite adresus.');
        document.getElementById('address-input').focus();
    }

    // --- Maršruto santrauka ---

    function formatDistance(meters) {
        if (meters < 1000) return `${Math.round(meters)} m`;
        return `${(meters / 1000).toFixed(1)} km`;
    }

    function formatDuration(seconds) {
        const minutes = Math.max(1, Math.round(seconds / 60));
        const hours = Math.floor(minutes / 60);
        const rest = minutes % 60;
        if (hours === 0) return `${minutes} min`;
        return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
    }

    // Laikas – visas maršrutas su sustojimais, „iki“ – kada apytiksliai bus baigta
    function showRouteSummary(distanceMeters, timeSeconds, originLabel, endLabel) {
        const box = document.getElementById('route-summary');
        box.classList.remove('is-message');
        document.getElementById('route-summary-text').innerHTML =
            `<strong>${formatDistance(distanceMeters)}</strong><span>·</span><strong>${formatDuration(timeSeconds)}</strong><span>·</span><span>iki <b id="route-summary-finish"></b></span>`
            + (originLabel ? `<small>nuo: ${escapeHtml(originLabel)}${endLabel ? ` → ${escapeHtml(endLabel)}` : ''}</small>` : '');
        box.hidden = false;
    }

    function showRouteSummaryMessage(message) {
        const box = document.getElementById('route-summary');
        box.classList.add('is-message');
        document.getElementById('route-summary-text').textContent = message;
        box.hidden = false;
    }

    function hideRouteSummary() {
        document.getElementById('route-summary').hidden = true;
    }

    // --- Maršruto braižymas ---

    function removeRouteLine() {
        if (routeLineLayer !== null) {
            map.removeLayer(routeLineLayer);
            routeLineLayer = null;
        }
    }

    function clearRouteDrawing() {
        routeRequestId++;
        clearTimeout(routeRebuildTimer);
        stopWaitingForConnection();
        removeRouteLine();
        isRouteCurrentlyBuilt = false;
        routeSchedule = null;
        hideRouteSummary();
    }

    // Pašalina tik apskaičiuotą maršrutą – adresai, jų tvarka, startas ir pabaiga lieka
    function hideRoute() {
        clearRouteDrawing();
        updateListState();
        renderMarkers();
        saveDataToLocalStorage();
        if (getSheetState() !== 'list') fitMapToPoints();
    }

    function drawRouteOnMap(feature, shouldFit) {
        const latlngs = feature.geometry.coordinates
            .map((coord) => [toFiniteNumber(coord[1]), toFiniteNumber(coord[0])])
            .filter(([lat, lng]) => lat !== null && lng !== null);

        if (latlngs.length < 2) throw new Error('HeiGIT negrąžino maršruto linijos.');

        removeRouteLine();
        routeLineLayer = L.layerGroup([
            L.polyline(latlngs, { color: '#ffffff', weight: 9, opacity: 0.95 }),
            L.polyline(latlngs, { color: getComputedStyle(document.documentElement).getPropertyValue('--route').trim() || '#0f766e', weight: 5, opacity: 1 })
        ]).addTo(map);

        if (shouldFit) {
            map.fitBounds(L.latLngBounds(latlngs), { padding: [32, 32], maxZoom: 16 });
        }
    }

    // Pagrindinis mygtukas. Kai nurodyta pabaiga, adresai pirmiausia sudėliojami
    // trumpiausiam keliui nuo starto iki pabaigos; be jos lieka sąrašo tvarka.
    async function createRoute() {
        if (!endPoint || pendingItems().length < 2) return buildFinalRoute();
        clearTimeout(routeRebuildTimer);
        const optimized = await optimizeRoute();
        if (optimized !== false) return optimized;
        const built = await buildFinalRoute();
        if (built) showToast('Nepavyko parinkti optimalios tvarkos – maršrutas sudarytas pagal sąrašą.', 4500);
        return built;
    }

    // Sudaro maršrutą per HeiGIT Directions API: nuo routeOrigin() per visus nepristatytus
    // adresus iki pabaigos (jei ji nurodyta)
    async function buildFinalRoute(shouldFit = true) {
        clearTimeout(routeRebuildTimer);
        if (!pendingItems().length) return false;

        const key = getOrsKey();
        if (!key) {
            showRouteSummaryMessage('Įveskite HeiGIT API raktą, kad būtų apskaičiuotas maršrutas.');
            openSettingsDialog('Norint apskaičiuoti maršrutą, įveskite HeiGIT API raktą.');
            return false;
        }

        const requestId = ++routeRequestId;
        if (!startPoint) showRouteSummaryMessage('Nustatoma jūsų vieta…');
        const origin = await resolveRouteOrigin();
        if (requestId !== routeRequestId) return false;
        if (!origin) {
            stopWaitingForConnection();
            showRouteSummaryMessage('Nepavyko nustatyti vietos. Leiskite naudoti GPS arba nurodykite startą.');
            return false;
        }

        const items = pendingItems();
        const pending = items.map(itemPoint);
        if (!pending.length) return false;
        // Tyliai kartojant pranešimas apie ryšį lieka vietoje
        if (routeRetryTimer === null) showRouteSummaryMessage('Skaičiuojamas maršrutas…');
        const end = endPoint;

        try {
            const coordinates = [[origin.lng, origin.lat], ...pending.map((point) => [point.lng, point.lat])];
            if (end) coordinates.push([end.lng, end.lat]);
            const feature = await fetchOrsDirections(coordinates, key);
            if (requestId !== routeRequestId) return false;

            drawRouteOnMap(feature, shouldFit);
            stopWaitingForConnection();
            isRouteCurrentlyBuilt = true;
            routeSchedule = planSchedule(items, legDurations(feature, coordinates), end, origin.departAt);

            const summary = feature.properties && feature.properties.summary;
            if (summary && Number.isFinite(summary.distance) && Number.isFinite(summary.duration)) {
                showRouteSummary(summary.distance, routeSchedule.totalMs / 1000, origin.label, end && end.title);
            } else {
                showRouteSummaryMessage('Maršrutas sukurtas.');
            }

            updateListState();
            renderMarkers();
            saveDataToLocalStorage();

            if (shouldFit && window.innerWidth <= 768) {
                window.scrollTo({ top: 0, behavior: 'smooth' });
            }
            return true;
        } catch (error) {
            if (requestId !== routeRequestId) return false;
            console.warn('[ORS] Maršruto klaida:', error);

            // Dingo ryšys – ankstesnis maršrutas lieka, atnaujinsime vėliau
            if (isTemporaryFailure(error) && (isRouteCurrentlyBuilt || routeRetryTimer !== null)) {
                waitForConnection();
                if (isRouteCurrentlyBuilt) routeSchedule = replanOffline(items, end, origin.departAt);
                showRouteSummaryMessage(isRouteCurrentlyBuilt
                    ? 'Nėra ryšio – rodomas ankstesnis maršrutas. Atnaujinsime automatiškai.'
                    : 'Nėra ryšio – maršrutas bus sudarytas, kai atsiras internetas.');
                updateListState();
                renderMarkers();
                saveDataToLocalStorage();
                return false;
            }

            stopWaitingForConnection();
            removeRouteLine();
            isRouteCurrentlyBuilt = false;
            routeSchedule = null;
            showRouteSummaryMessage(describeOrsFailure(
                error,
                'Nepavyko apskaičiuoti maršruto. Patikrinkite interneto ryšį ir bandykite dar kartą.'
            ));
            updateListState();
            saveDataToLocalStorage();
            return false;
        }
    }

    // HeiGIT Optimization (VROOM): sudėlioja nepristatytus adresus optimalia tvarka
    async function optimizeRoute() {
        if (isOptimizing) return;

        if (pendingItems().length < 2) return;

        const key = getOrsKey();
        if (!key) {
            openSettingsDialog('Norint apskaičiuoti optimalų maršrutą, įveskite HeiGIT API raktą.');
            return;
        }

        setOptimizingState(true);
        const origin = await resolveRouteOrigin();
        setOptimizingState(false);
        if (!origin) {
            showRouteSummaryMessage('Nepavyko nustatyti vietos. Leiskite naudoti GPS arba nurodykite startą.');
            return;
        }

        const pending = pendingItems();
        if (pending.length < 2) return;

        const jobs = pending.map((item, index) => {
            const { lat, lng } = itemPoint(item);
            return { id: index, location: [lng, lat] };
        });

        setOptimizingState(true);
        const end = endPoint;
        const vehicle = { id: 0, profile: ORS_PROFILE, start: [origin.lng, origin.lat] };
        if (end) vehicle.end = [end.lng, end.lat];

        try {
            const data = await fetchOrs(ORS_OPTIMIZATION_URL, key, { jobs, vehicles: [vehicle] });
            if (!data || data.code !== 0) throw new Error('HeiGIT negalėjo suplanuoti optimalaus maršruto.');

            const route = Array.isArray(data.routes) ? data.routes[0] : null;
            const order = route && Array.isArray(route.steps)
                ? route.steps.filter((step) => step.type === 'job').map((step) => step.job)
                : [];
            if (order.length < 2) throw new Error('HeiGIT negrąžino optimizuotos tvarkos.');

            // Jei sąrašas pasikeitė kol laukėme atsakymo, tvarka nebetinka
            const current = pendingItems();
            if (end !== endPoint || current.length !== pending.length || current.some((item, i) => item !== pending[i])) {
                throw new Error('Adresų sąrašas pasikeitė skaičiavimo metu. Bandykite dar kartą.');
            }

            applyOptimizedOrder(order, pending);
            setOptimizingState(false);
            await buildFinalRoute(true);
            showToast('Adresai sudėlioti optimalia tvarka');
            return true;
        } catch (error) {
            console.warn('[ORS] Optimizavimo klaida:', error);
            showRouteSummaryMessage(describeOrsFailure(error, 'Nepavyko apskaičiuoti optimalaus maršruto.'));
            return false;
        } finally {
            setOptimizingState(false);
        }
    }

    // Pristatyti adresai lieka viršuje (pristatymo tvarka), po jų – optimizuota tvarka
    function applyOptimizedOrder(order, pending) {
        const listContainer = document.getElementById('address-list');
        const delivered = getItems()
            .filter(isItemDone)
            .sort((a, b) => Number(a.dataset.doneAt || 0) - Number(b.dataset.doneAt || 0));

        const ordered = [];
        order.forEach((jobId) => {
            const item = pending[jobId];
            if (item && !ordered.includes(item)) ordered.push(item);
        });
        // Adresai, kurių optimizatorius nepriskyrė, lieka gale
        pending.forEach((item) => {
            if (!ordered.includes(item)) ordered.push(item);
        });

        [...delivered, ...ordered].forEach((item) => listContainer.appendChild(item));
        updateListState();
        renderMarkers();
        saveDataToLocalStorage();
    }

    function setOptimizingState(busy) {
        isOptimizing = busy;
        document.body.classList.toggle('is-busy', busy);

        const btn = document.getElementById('optimize-btn');
        btn.classList.toggle('is-loading', busy);
        btn.setAttribute('aria-busy', String(busy));
        btn.querySelector('.btn-text').textContent = busy ? 'Skaičiuojama…' : 'Optimali tvarka';
        updateListState();
    }

    // Atidaro likusį maršrutą Google Maps navigacijai
    function openRouteInGoogleMaps() {
        // Be starto origin nenurodome – Google Maps pats naudoja dabartinę vietą
        const origin = startPoint ? routeOrigin() : null;
        let targets = pendingItems().map(itemPoint);
        if (!targets.length) return;

        // Pabaiga – paskutinis taškas; jei visi taškai netelpa, atidaroma tik pirma dalis
        if (endPoint) targets.push(endPoint);
        if (targets.length > MAX_GOOGLE_WAYPOINTS + 1) {
            targets = targets.slice(0, MAX_GOOGLE_WAYPOINTS + 1);
            showToast(`Google Maps priima iki ${MAX_GOOGLE_WAYPOINTS + 1} taškų – atidaromi pirmieji ${targets.length}.`, 4500);
        }

        const destination = targets[targets.length - 1];
        const waypoints = targets.slice(0, -1);

        let url = 'https://www.google.com/maps/dir/?api=1&travelmode=driving'
            + (origin ? `&origin=${origin.lat},${origin.lng}` : '')
            + `&destination=${destination.lat},${destination.lng}`;
        if (waypoints.length) {
            url += `&waypoints=${waypoints.map((point) => `${point.lat},${point.lng}`).join('|')}`;
        }
        window.open(url, '_blank', 'noopener');
    }

    // --- Išsaugojimas ---

    function saveDataToLocalStorage() {
        const items = getItems().map((item) => ({
            ...itemPoint(item),
            done: isItemDone(item),
            doneAt: item.dataset.doneAt ? Number(item.dataset.doneAt) : null
        }));

        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify({
                startPoint,
                endPoint,
                deliveryAddresses: items,
                routeBuilt: isRouteCurrentlyBuilt || routeRetryTimer !== null
            }));
        } catch (error) {
            console.warn('Nepavyko išsaugoti maršruto:', error);
        }
    }

    function loadDataFromLocalStorage() {
        let data = null;
        try {
            data = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
        } catch (error) {
            console.error('Klaida įkeliant išsaugotus duomenis:', error);
        }

        if (data && typeof data === 'object') {
            const startLat = data.startPoint ? toFiniteNumber(data.startPoint.lat) : null;
            const startLng = data.startPoint ? toFiniteNumber(data.startPoint.lng) : null;
            if (startLat !== null && startLng !== null) {
                startPoint = { title: String(data.startPoint.title || 'Startas'), lat: startLat, lng: startLng };
                document.getElementById('start-point-text').innerHTML = titleHtml(startPoint.title);
                document.getElementById('start-point-display').hidden = false;
                document.querySelector('.start-input-box').hidden = true;
            }

            const endLat = data.endPoint ? toFiniteNumber(data.endPoint.lat) : null;
            const endLng = data.endPoint ? toFiniteNumber(data.endPoint.lng) : null;
            if (endLat !== null && endLng !== null) {
                applyEndPoint({ title: String(data.endPoint.title || 'Pabaiga'), lat: endLat, lng: endLng });
            }

            const listContainer = document.getElementById('address-list');
            (Array.isArray(data.deliveryAddresses) ? data.deliveryAddresses : []).forEach((addr) => {
                const lat = addr ? toFiniteNumber(addr.lat) : null;
                const lng = addr ? toFiniteNumber(addr.lng) : null;
                if (lat === null || lng === null) return;
                const title = String(addr.title || 'Adresas');
                listContainer.appendChild(createAddressListItem(title, lat, lng, Boolean(addr.done), toFiniteNumber(addr.doneAt)));
            });
        }

        updateListState();
        renderMarkers();
        if (startPoint || endPoint || getItems().length) fitMapToPoints();

        if (data && data.routeBuilt && pendingItems().length && getOrsKey()) {
            waitForConnection(); // jei ryšio nėra, maršrutas atsiras vėliau
            showRouteSummaryMessage('Skaičiuojamas maršrutas…');
            buildFinalRoute(false);
        }
    }

    // --- Meniu ---

    // --- Šoninė panelė / telefono „užuolaida“ ---
    // Trys būsenos: 'map' – beveik visas žemėlapis, 'normal' – pusiau, 'list' – tik sąrašas.
    // Kompiuteryje 'map' tiesiog paslepia šoninę panelę, 'list' neturi poveikio.

    function getSheetState() {
        if (document.body.classList.contains('map-hidden')) return 'list';
        if (document.body.classList.contains('sidebar-hidden')) return 'map';
        return 'normal';
    }

    function setSheetState(state) {
        // Suskleidus turi matytis antraštė, o ne sąrašo vidurys
        if (state === 'map') document.getElementById('sidebar').scrollTop = 0;
        document.body.classList.toggle('sidebar-hidden', state === 'map');
        document.body.classList.toggle('map-hidden', state === 'list');

        const listBtn = document.getElementById('toggle-sidebar-btn');
        const listText = state === 'map' ? 'Rodyti sąrašą' : 'Slėpti sąrašą';
        const listLabel = listBtn.querySelector('.btn-label');
        if (listLabel) listLabel.textContent = listText;
        listBtn.title = listText;
        listBtn.setAttribute('aria-expanded', String(state !== 'map'));

        const mapBtn = document.getElementById('map-toggle-btn');
        const mapText = state === 'list' ? 'Rodyti žemėlapį' : 'Slėpti žemėlapį';
        mapBtn.title = mapText;
        mapBtn.setAttribute('aria-label', mapText);
        mapBtn.setAttribute('aria-pressed', String(state === 'list'));

        try { localStorage.setItem('adpakas_map_hidden', state === 'list' ? '1' : '0'); } catch (error) { /* nesvarbu */ }
        setTimeout(() => map.invalidateSize(), 500);
    }

    function setMapHidden(hidden) {
        setSheetState(hidden ? 'list' : 'normal');
    }

    function toggleMap() {
        setSheetState(getSheetState() === 'list' ? 'normal' : 'list');
    }

    function toggleSidebar() {
        setSheetState(getSheetState() === 'map' ? 'normal' : 'map');
    }

    // Užuolaidos tempimas pirštu (tik telefone): už antraštės juostos
    (() => {
        const head = document.querySelector('.panel-head');
        const mapElement = document.getElementById('map');
        const isPhone = () => window.matchMedia('(max-width: 559px), (max-width: 768px) and (min-height: 501px)').matches;

        // Saugi apatinė zona (iPhone „Home“ juosta) pikseliais
        const safeProbe = document.createElement('div');
        safeProbe.style.cssText = 'position:fixed;left:0;bottom:0;width:0;height:env(safe-area-inset-bottom,0px);visibility:hidden;pointer-events:none';
        document.body.appendChild(safeProbe);

        function updateHeadHeight() {
            document.documentElement.style.setProperty('--head-h', `${head.offsetHeight}px`);
        }
        updateHeadHeight();
        window.addEventListener('resize', updateHeadHeight);

        // Žemėlapio aukštis kiekvienoje būsenoje (žr. style.css)
        function snapHeights() {
            const total = document.body.clientHeight;
            const share = parseFloat(getComputedStyle(document.body).getPropertyValue('--map-share')) || 40;
            return {
                list: 0,
                normal: (window.innerHeight * share) / 100 + 16,
                map: total + 16 - head.offsetHeight - safeProbe.offsetHeight
            };
        }

        let drag = null;
        let frame = 0;

        head.addEventListener('pointerdown', (event) => {
            if (!isPhone() || event.target.closest('button, a, input, select')) return;
            drag = {
                id: event.pointerId,
                startY: event.clientY,
                startHeight: mapElement.getBoundingClientRect().height,
                startState: getSheetState(),
                lastY: event.clientY,
                lastTime: event.timeStamp,
                velocity: 0,
                moved: false
            };
            head.setPointerCapture(event.pointerId);
        });

        head.addEventListener('pointermove', (event) => {
            if (!drag || event.pointerId !== drag.id) return;
            const dy = event.clientY - drag.startY;
            if (!drag.moved) {
                if (Math.abs(dy) < 6) return;
                drag.moved = true;
                document.body.classList.add('sheet-dragging');
            }

            const heights = snapHeights();
            const height = Math.min(heights.map, Math.max(0, drag.startHeight + dy));
            mapElement.style.height = `${height}px`;

            const dt = event.timeStamp - drag.lastTime;
            if (dt > 0) drag.velocity = (event.clientY - drag.lastY) / dt;
            drag.lastY = event.clientY;
            drag.lastTime = event.timeStamp;

            if (!frame) {
                frame = requestAnimationFrame(() => {
                    frame = 0;
                    map.invalidateSize({ pan: false });
                });
            }
        });

        function endDrag(event) {
            if (!drag || event.pointerId !== drag.id) return;
            const current = drag;
            drag = null;

            if (!current.moved) {
                // Paspaudimas ant suskleistos užuolaidos ją atidaro
                if (current.startState === 'map') setSheetState('normal');
                return;
            }

            const heights = snapHeights();
            const order = ['list', 'normal', 'map']; // nuo mažiausio žemėlapio iki didžiausio
            const height = mapElement.getBoundingClientRect().height;
            let target;

            if (Math.abs(current.velocity) > 0.45) {
                // Greitas brūkštelėjimas – į kitą būseną ta kryptimi
                const index = order.indexOf(current.startState) + (current.velocity > 0 ? 1 : -1);
                target = order[Math.min(order.length - 1, Math.max(0, index))];
            } else {
                target = order.reduce((best, state) => {
                    return Math.abs(heights[state] - height) < Math.abs(heights[best] - height) ? state : best;
                }, 'normal');
            }

            document.body.classList.remove('sheet-dragging');
            mapElement.style.height = '';
            setSheetState(target);
        }

        head.addEventListener('pointerup', endDrag);
        head.addEventListener('pointercancel', endDrag);
    })();

    window.addEventListener('resize', () => map.invalidateSize());

    // Kol keičiasi žemėlapio aukštis (animacija), Leaflet kas kadrą perskaičiuoja dydį,
    // kad atsiveriančioje dalyje iškart matytųsi žemėlapis, o ne tuščias plotas
    (() => {
        const mapElement = document.getElementById('map');
        let resizing = false;
        const tick = () => {
            map.invalidateSize({ pan: false });
            if (resizing) requestAnimationFrame(tick);
        };
        mapElement.addEventListener('transitionstart', (event) => {
            if (event.target !== mapElement || event.propertyName !== 'height' || resizing) return;
            resizing = true;
            requestAnimationFrame(tick);
        });
        const stop = (event) => {
            if (event.target !== mapElement || event.propertyName !== 'height') return;
            resizing = false;
            map.invalidateSize();
        };
        mapElement.addEventListener('transitionend', stop);
        mapElement.addEventListener('transitioncancel', stop);
    })();

    // --- HeiGIT (openrouteservice) ---

    function getOrsKey() {
        try {
            return (localStorage.getItem(ORS_KEY_STORAGE) || '').trim();
        } catch (error) {
            return '';
        }
    }

    function setOrsKey(key) {
        try {
            if (key) localStorage.setItem(ORS_KEY_STORAGE, key);
            else localStorage.removeItem(ORS_KEY_STORAGE);
        } catch (error) {
            console.warn('Nepavyko išsaugoti API rakto:', error);
        }
        updateSettingsButtonState();
    }

    function updateSettingsButtonState() {
        const btn = document.getElementById('settings-btn');
        if (!btn) return;

        const hasKey = Boolean(getOrsKey());
        btn.classList.toggle('has-key', hasKey);
        const label = hasKey ? 'HeiGIT API raktas (įvestas)' : 'HeiGIT API raktas';
        btn.title = label;
        btn.setAttribute('aria-label', label);
    }

    function openSettingsDialog(message) {
        const dialog = document.getElementById('settings-dialog');
        if (!dialog) return;

        const input = document.getElementById('ors-key-input');
        const status = document.getElementById('settings-status');
        const clearBtn = document.getElementById('settings-clear-btn');

        input.value = getOrsKey();
        const diag = document.getElementById('screen-diag');
        if (diag) {
            diag.textContent = `${window.innerWidth}×${window.innerHeight}, ekranas ${screen.width}×${screen.height}`
                + (navigator.standalone === true ? ', programa' : ', naršyklė');
        }
        status.hidden = !message;
        status.textContent = message || '';
        clearBtn.hidden = !getOrsKey();

        if (typeof dialog.showModal === 'function') {
            if (!dialog.open) dialog.showModal();
        } else {
            dialog.setAttribute('open', '');
        }

        setTimeout(() => input.focus(), 60);
    }

    function closeSettingsDialog() {
        const dialog = document.getElementById('settings-dialog');
        if (!dialog) return;
        if (typeof dialog.close === 'function') dialog.close();
        else dialog.removeAttribute('open');
    }

    function saveOrsKey(event) {
        event.preventDefault();
        const input = document.getElementById('ors-key-input');
        const status = document.getElementById('settings-status');
        const key = input.value.trim();

        if (!key) {
            status.hidden = false;
            status.textContent = 'Įveskite API raktą.';
            return;
        }

        setOrsKey(key);
        closeSettingsDialog();
    }

    function clearOrsKey() {
        setOrsKey('');
        document.getElementById('ors-key-input').value = '';
        document.getElementById('settings-clear-btn').hidden = true;
        const status = document.getElementById('settings-status');
        status.hidden = false;
        status.textContent = 'Raktas pašalintas.';
    }

    // Užklausa su laiko riba; laikinos klaidos (ryšys, limitas, serveris) pažymimos
    async function fetchOrs(url, key, body) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), ORS_TIMEOUT_MS);
        try {
            const response = await fetch(url, {
                method: 'POST',
                signal: controller.signal,
                headers: {
                    'Authorization': key,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(body)
            });
            if (!response.ok) {
                const error = new Error(await describeOrsError(response));
                error.temporary = response.status === 429 || response.status >= 500;
                throw error;
            }
            return await response.json();
        } catch (error) {
            if (!controller.signal.aborted) throw error;
            const timeout = new Error('HeiGIT neatsako. Patikrinkite interneto ryšį.');
            timeout.temporary = true;
            throw timeout;
        } finally {
            clearTimeout(timer);
        }
    }

    function isNetworkError(error) {
        const message = error && typeof error.message === 'string' ? error.message : '';
        return /failed to fetch|network ?error|load failed|network request failed|network connection|offline/i.test(message);
    }

    function isTemporaryFailure(error) {
        return Boolean(error && error.temporary) || isNetworkError(error);
    }

    async function describeOrsError(response) {
        let detail = '';
        try {
            const data = await response.json();
            if (data && data.error) detail = data.error.message || data.error;
        } catch (error) { /* atsakymas be JSON */ }

        if (response.status === 401 || response.status === 403) {
            return 'HeiGIT atmetė API raktą. Patikrinkite jį nustatymuose.';
        }
        if (response.status === 429) {
            return 'Viršytas HeiGIT užklausų limitas. Pabandykite po kelių minučių.';
        }
        const suffix = typeof detail === 'string' && detail ? ` (${detail})` : '';
        return `HeiGIT klaida (${response.status})${suffix}`;
    }

    // Tinklo / CORS klaidos neturi rodyti angl. „Failed to fetch“
    function describeOrsFailure(error, fallback) {
        const message = error && typeof error.message === 'string' ? error.message : '';
        if (isNetworkError(error) || (error && error.name === 'TypeError')) {
            return 'Nepavyko susisiekti su HeiGIT. Patikrinkite interneto ryšį ir API raktą nustatymuose.';
        }
        return message || fallback;
    }

    async function fetchOrsDirections(coordinates, key) {
        const data = await fetchOrs(`${ORS_DIRECTIONS_URL}/${ORS_PROFILE}/geojson`, key, {
            coordinates,
            instructions: true
        });
        const feature = data && Array.isArray(data.features) ? data.features[0] : null;
        if (!feature || !feature.geometry || !Array.isArray(feature.geometry.coordinates)) {
            throw new Error('HeiGIT negrąžino maršruto geometrijos.');
        }
        return feature;
    }
    // Paieškos laukai: 'start', 'end' arba 'delivery'
    function searchField(type) {
        if (type === 'start') return { input: 'start-input', box: 'start-suggestions' };
        if (type === 'end') return { input: 'end-input', box: 'end-suggestions' };
        return { input: 'address-input', box: 'suggestions' };
    }

    function debounceSearch(value, type) {
        clearTimeout(searchTimeout);
        const suggestionsBox = document.getElementById(searchField(type).box);
        const query = value.trim();

        if (query.length < 3) {
            suggestionsBox.style.display = 'none';
            suggestionsBox.textContent = '';
            if (searchAbortController) {
                searchAbortController.abort();
                searchAbortController = null;
            }
            return;
        }

        // Photon leidžia autocomplete dažniau; Nominatim atsarginis kelias
        // pats laiko 1 užklausos per sekundę limitą.
        searchTimeout = setTimeout(() => {
            fetchSuggestions(query, type);
        }, SEARCH_DEBOUNCE_MS);
    }

    function showSuggestionMessage(box, message) {
        box.textContent = '';
        const div = document.createElement('div');
        div.className = 'suggestion-item suggestion-info';
        div.textContent = message;
        box.appendChild(div);
        box.style.display = 'block';
    }

    // --- Adresų paieškos pagalbinės funkcijos ---

    function createAbortError() {
        const error = new Error('Aborted');
        error.name = 'AbortError';
        return error;
    }

    function delayWithSignal(ms, signal) {
        return new Promise((resolve, reject) => {
            if (signal && signal.aborted) {
                reject(createAbortError());
                return;
            }

            const onAbort = () => {
                clearTimeout(timer);
                reject(createAbortError());
            };

            const timer = setTimeout(() => {
                if (signal) signal.removeEventListener('abort', onAbort);
                resolve();
            }, ms);

            if (signal) signal.addEventListener('abort', onAbort, { once: true });
        });
    }

    // Nuima lietuviškus diakritikus ir suvienodina gatvių santrumpas.
    // Taip "gatvė", "gatve", "g." ir "g" tampa tuo pačiu žodžiu.
    function normalizeSearchText(value) {
        return String(value || '')
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/\bgatves?\b/g, 'g')
            .replace(/\bprospekt(as|o|a)?\b/g, 'pr')
            .replace(/\baikstes?\b/g, 'a')
            .replace(/\bplent(as|o|a)?\b/g, 'pl')
            .replace(/\bskver(as|o|a)?\b/g, 'skv')
            .replace(/[^a-z0-9]+/g, ' ')
            .trim()
            .replace(/\s+/g, ' ');
    }

    function tokenizeSearch(value) {
        const normalized = normalizeSearchText(value);
        return normalized ? normalized.split(' ') : [];
    }

    function editDistance(a, b) {
        if (a === b) return 0;
        if (!a.length) return b.length;
        if (!b.length) return a.length;

        let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
        const current = new Array(b.length + 1);

        for (let i = 1; i <= a.length; i++) {
            current[0] = i;
            for (let j = 1; j <= b.length; j++) {
                const cost = a[i - 1] === b[j - 1] ? 0 : 1;
                current[j] = Math.min(
                    current[j - 1] + 1,
                    previous[j] + 1,
                    previous[j - 1] + cost
                );
            }
            for (let j = 0; j <= b.length; j++) previous[j] = current[j];
        }

        return previous[b.length];
    }

    // 1 – žodžiai sutampa, 0 – visiškai skirtingi. Trumpi žodžiai ir
    // numeriai turi sutapti tiksliai, kad neatsirastų klaidingų pasiūlymų.
    function tokenSimilarity(a, b) {
        if (a === b) return 1;
        const maxLength = Math.max(a.length, b.length);
        if (maxLength <= 2) return 0;

        const similarity = 1 - editDistance(a, b) / maxLength;
        return similarity >= 0.5 ? similarity : 0;
    }

    function findHouseNumber(tokens) {
        for (let i = tokens.length - 1; i >= 0; i--) {
            const token = tokens[i];
            if (!/^\d+[a-z]?$/.test(token)) continue;
            // "6-oji" yra gatvės numeris, o ne namo numeris
            if (tokens[i + 1] === 'oji' || tokens[i + 1] === 'osios') continue;
            return token;
        }
        return null;
    }

    // Santrumpos, kurios neturi įtakos paieškos patikimumui
    const GENERIC_SEARCH_TOKENS = new Set(['g', 'pr', 'pl', 'a', 'skv', 'sk', 'k']);

    function isSignificantToken(token) {
        if (!token) return false;
        if (/^\d+[a-z]?$/.test(token)) return false;
        if (token.length < 2) return false;
        return !GENERIC_SEARCH_TOKENS.has(token);
    }

    // Grąžina reikšmingus užklausos žodžius ir jų žetonus
    function significantQueryWords(query) {
        return String(query || '')
            .trim()
            .split(/\s+/)
            .map((word) => ({
                word,
                tokens: tokenizeSearch(word).filter(isSignificantToken)
            }))
            .filter(({ tokens }) => tokens.length > 0);
    }

    function candidateTokensForSuggestions(suggestions) {
        const tokens = new Set();
        suggestions.forEach((suggestion) => {
            const haystack = [suggestion.name, suggestion.primary, suggestion.street, suggestion.city]
                .filter(Boolean)
                .join(' ');
            tokenizeSearch(haystack).forEach((token) => tokens.add(token));
        });
        return [...tokens];
    }

    function wordMatchScore(tokens, candidateTokens) {
        let total = 0;
        tokens.forEach((token) => {
            let best = 0;
            candidateTokens.forEach((candidateToken) => {
                const similarity = tokenSimilarity(token, candidateToken);
                if (similarity > best) best = similarity;
            });
            total += best;
        });
        return tokens.length ? total / tokens.length : 0;
    }

    // Ar bent vienas pasiūlymas patikimai atitinka visus reikšmingus žodžius?
    // Jei ne – bandysime „silpnesnį“ užklausos variantą.
    function hasConfidentMatch(query, suggestions) {
        if (!suggestions.length) return false;

        const words = significantQueryWords(query);
        if (!words.length) return true;

        const candidateTokens = candidateTokensForSuggestions(suggestions);
        return words.every(({ tokens }) => tokens.every((token) => {
            return candidateTokens.some((candidateToken) => {
                return tokenSimilarity(token, candidateToken) >= 0.6;
            });
        }));
    }

    // Pašalina labiausiai netinkantį žodį – taip atsigaunama, kai žmogus
    // praleidžia pirmą (ar bet kurią) raidę ilgame žodyje.
    function buildRelaxedQuery(query, suggestions) {
        const words = significantQueryWords(query);
        if (words.length < 2) return null;

        const candidateTokens = candidateTokensForSuggestions(suggestions);
        const scored = words
            .map((entry) => ({ ...entry, score: wordMatchScore(entry.tokens, candidateTokens) }))
            .sort((a, b) => a.score - b.score);

        const weakest = scored[0];
        if (!weakest || weakest.score >= 0.6) return null;

        const allWords = String(query || '').trim().split(/\s+/);
        const index = allWords.findIndex((word) => word === weakest.word);
        if (index === -1) return null;

        const relaxed = allWords.filter((_, wordIndex) => wordIndex !== index).join(' ').trim();
        if (!relaxed) return null;
        if (!significantQueryWords(relaxed).length) return null;
        return relaxed;
    }

    function pushUniquePart(parts, value) {
        const text = String(value || '').trim();
        if (!text) return;
        const normalized = normalizeSearchText(text);
        if (!normalized) return;
        if (parts.some((part) => normalizeSearchText(part) === normalized)) return;
        parts.push(text);
    }

    // Photon atsakymą paverčiame vienodu pasiūlymo objektu
    function photonFeatureToSuggestion(feature) {
        if (!feature || feature.type !== 'Feature') return null;
        const props = feature.properties || {};
        if (props.countrycode && String(props.countrycode).toUpperCase() !== 'LT') return null;

        const coordinates = feature.geometry && feature.geometry.coordinates;
        const lng = toFiniteNumber(Array.isArray(coordinates) ? coordinates[0] : null);
        const lat = toFiniteNumber(Array.isArray(coordinates) ? coordinates[1] : null);
        if (lat === null || lng === null) return null;

        const street = String(props.street || '').trim();
        const house = String(props.housenumber || '').trim();
        const locality = String(props.locality || props.district || '').trim();
        const city = String(props.city || props.town || props.village || props.municipality || '').trim();
        const name = String(props.name || '').trim();

        const parts = [];
        if (street) {
            pushUniquePart(parts, house ? `${street} ${house}` : street);
        } else if (name) {
            pushUniquePart(parts, name);
        }
        // Miesto rajoną (pvz. „Vingriai“) rodome tik kai nėra miesto – kitaip jis atrodo kaip kita vietovė
        if (!city) pushUniquePart(parts, locality);
        pushUniquePart(parts, city);

        let label = parts.join(', ');
        if (!label) {
            label = [name, props.county, props.state]
                .map((value) => String(value || '').trim())
                .filter(Boolean)
                .join(', ');
        }
        if (!label) return null;

        return {
            label,
            // Pavadinimas atskirai – tik kai jis nėra pats adresas
            name: street && normalizeSearchText(name) !== normalizeSearchText(parts[0]) ? name : '',
            primary: street ? (house ? `${street} ${house}` : street) : name,
            lat,
            lng,
            street,
            house,
            city,
            locality,
            kind: String(props.type || ''),
            osmKey: String(props.osm_key || '')
        };
    }

    // Nominatim atsakymą paverčiame tuo pačiu formatu
    function nominatimItemToSuggestion(item) {
        const address = item.address || {};
        const name = String(item.name || '').trim();
        const street = String(address.road || address.pedestrian || address.cycleway || address.footway || '').trim();
        const house = String(address.house_number || '').trim();
        const locality = String(address.suburb || address.neighbourhood || address.village || '').trim();
        const city = String(address.city || address.town || address.municipality || '').trim();

        const hasPlaceName = Boolean(name && name !== street && name !== city && name !== house);
        const parts = [];
        if (hasPlaceName && !street) pushUniquePart(parts, name);
        if (street) {
            pushUniquePart(parts, house ? `${street} ${house}` : street);
        }
        // Miesto rajoną (pvz. „Vingriai“) rodome tik kai nėra miesto – kitaip jis atrodo kaip kita vietovė
        if (!city) pushUniquePart(parts, locality);
        pushUniquePart(parts, city);

        let label = parts.join(', ');
        if (!street || !label || label.length < 6) {
            label = String(item.display_name || '').replace(', Lietuva', '').trim();
        }

        const lat = toFiniteNumber(item.lat);
        const lng = toFiniteNumber(item.lon);
        if (!label || lat === null || lng === null) return null;

        return {
            label,
            name: hasPlaceName && street ? name : '',
            primary: street ? (house ? `${street} ${house}` : street) : (name || label),
            lat,
            lng,
            street,
            house,
            city,
            locality,
            kind: house ? 'house' : (street ? 'street' : ''),
            osmKey: ''
        };
    }

    // Kuo labiau pasiūlymas panašus į įvestą tekstą, tuo jis aukščiau.
    // Namo numeris turi didelį svorį, kad "6-oji g. 10" neatsirastų
    // prieš "6-oji g. 10" esant kitam namui.
    function scoreSuggestion(query, suggestion) {
        const queryTokens = tokenizeSearch(query);
        if (!queryTokens.length) return 0;

        const haystack = [suggestion.name, suggestion.primary, suggestion.street, suggestion.city]
            .filter(Boolean)
            .join(' ');
        const candidateTokens = tokenizeSearch(haystack);
        if (!candidateTokens.length) return 0;

        let total = 0;
        let exactMatches = 0;

        queryTokens.forEach((queryToken) => {
            let best = 0;
            candidateTokens.forEach((candidateToken) => {
                const similarity = tokenSimilarity(queryToken, candidateToken);
                if (similarity > best) best = similarity;
            });
            total += best;
            if (best === 1) exactMatches += 1;
        });

        let score = total / queryTokens.length;
        score += (exactMatches / queryTokens.length) * 0.2;

        const house = findHouseNumber(queryTokens);
        if (house) {
            const candidateHouse = normalizeSearchText(suggestion.house || '');
            if (candidateHouse && candidateHouse === house) score += 0.35;
            else if (candidateHouse) score -= 0.2;
            else score -= 0.1;
        }

        if (house) {
            if (suggestion.kind === 'house') score += 0.08;
            if (suggestion.kind === 'street') score -= 0.05;
        } else {
            // Kai namo numerio dar nėra, gatvė naudingesnė už atsitiktinį namą
            if (suggestion.kind === 'street') score += 0.08;
            if (suggestion.kind === 'house') score -= 0.02;
        }

        return score;
    }

    // Ar ieškota pagal įstaigos pavadinimą (viešbutį, restoraną), o ne pagal adresą?
    // Žodis turi atitikti pavadinimą geriau nei gatvę ar miestą.
    function matchesPlaceName(query, suggestion) {
        if (!suggestion.name) return false;
        const nameTokens = tokenizeSearch(suggestion.name);
        const addressTokens = tokenizeSearch([suggestion.primary, suggestion.city, suggestion.locality].join(' '));
        return tokenizeSearch(query).filter(isSignificantToken).some((token) => {
            const inName = wordMatchScore([token], nameTokens);
            return inName >= 0.6 && inName > wordMatchScore([token], addressTokens);
        });
    }

    // „Hotel Narutis · Pilies g. 24, Vilnius“
    function withPlaceName(query, suggestion) {
        if (!matchesPlaceName(query, suggestion)) return suggestion;
        return { ...suggestion, label: `${suggestion.name}${PLACE_SEPARATOR}${suggestion.label}` };
    }

    function rankSuggestions(query, suggestions) {
        const seen = new Set();
        const kept = [];

        return suggestions
            .filter((suggestion) => suggestion && suggestion.label)
            .map((suggestion) => ({ suggestion: withPlaceName(query, suggestion), score: scoreSuggestion(query, suggestion) }))
            .sort((a, b) => b.score - a.score)
            .filter(({ suggestion }) => {
                const key = [
                    normalizeSearchText(suggestion.label),
                    suggestion.lat.toFixed(5),
                    suggestion.lng.toFixed(5)
                ].join('|');
                if (seen.has(key)) return false;
                seen.add(key);

                // Tas pats adresas iš kelių OSM objektų (įėjimai, įstaigos) – rodome tik vieną
                const label = normalizeSearchText(suggestion.label);
                const isNearDuplicate = kept.some((other) => other.label === label
                    && Math.abs(other.lat - suggestion.lat) < 0.001
                    && Math.abs(other.lng - suggestion.lng) < 0.0015);
                if (isNearDuplicate) return false;
                kept.push({ label, lat: suggestion.lat, lng: suggestion.lng });
                return true;
            })
            .slice(0, MAX_SUGGESTIONS)
            .map(({ suggestion }) => suggestion);
    }

    // Paieškos centras: starto taškas, o jei jo nėra – žemėlapio centras
    function searchBiasPoint() {
        if (startPoint) return { lat: startPoint.lat, lng: startPoint.lng };
        const center = map.getCenter();
        return { lat: center.lat, lng: center.lng };
    }

    function distanceKm(a, b) {
        const rad = Math.PI / 180;
        const dLat = (b.lat - a.lat) * rad;
        const dLng = (b.lng - a.lng) * rad;
        const h = Math.sin(dLat / 2) ** 2
            + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
        return 12742 * Math.asin(Math.sqrt(h));
    }

    async function fetchPhotonSuggestions(query, signal, limit = 15, bbox = LITHUANIA_BBOX) {
        const url = new URL(PHOTON_SEARCH_URL);
        url.searchParams.set('q', query);
        url.searchParams.set('limit', String(limit));
        url.searchParams.set('bbox', bbox);
        // Pirmiau rodome adresus arčiau dabartinės žemėlapio vietos
        const center = searchBiasPoint();
        url.searchParams.set('lat', center.lat.toFixed(4));
        url.searchParams.set('lon', center.lng.toFixed(4));
        url.searchParams.set('location_bias_scale', '0.3');

        // Photon gali būti neprieinamas – po kelių sekundžių persijungiame
        // į Nominatim, kad paieška neliktų amžinai „Ieškoma…“.
        const controller = new AbortController();
        const onAbort = () => controller.abort();
        if (signal) {
            if (signal.aborted) controller.abort();
            else signal.addEventListener('abort', onAbort, { once: true });
        }

        let timedOut = false;
        const timer = setTimeout(() => {
            timedOut = true;
            controller.abort();
        }, PHOTON_TIMEOUT_MS);

        try {
            const response = await fetch(url.toString(), {
                signal: controller.signal,
                headers: { Accept: 'application/json' }
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);

            const data = await response.json();
            const features = Array.isArray(data.features) ? data.features : [];
            return features.map(photonFeatureToSuggestion).filter(Boolean);
        } catch (error) {
            if (timedOut) {
                const timeoutError = new Error('Photon timeout');
                timeoutError.name = 'TimeoutError';
                throw timeoutError;
            }
            throw error;
        } finally {
            clearTimeout(timer);
            if (signal) signal.removeEventListener('abort', onAbort);
        }
    }

    // Lietuviškas kelintinis skaičius: 3-ioji, 13-oji, 18-oji, 23-ioji
    function lithuanianOrdinalSuffix(number) {
        const value = Number(number);
        if (!Number.isFinite(value)) return 'oji';
        return value % 10 === 3 && value % 100 !== 13 ? 'ioji' : 'oji';
    }

    // "Kryzioku sodu 18 10" -> "Kryzioku sodu 18-oji g. 10"
    // Taip pat sutvarko trūkstamą "-oji" arba "g.".
    function expandSoduStreetNumber(query) {
        const text = String(query || '').trim();
        if (!text) return null;

        const pattern = /(^|[\s,.;])([^\s,.;]*sod[^\s,.;]*)\s+(\d{1,3})(?:\s*[-–]?\s*(oji|osios|asis))?\s*((?:g\.?|gatv[eė]s?)\s+)?(\d{1,4}[a-z]?)(?=$|[\s,.;])/i;

        let changed = false;
        const expanded = text.replace(pattern, (full, prefix, sodWord, number, ordinal, streetWord, house) => {
            const hasOrdinal = Boolean(ordinal);
            const hasStreetWord = Boolean(streetWord);
            if (hasOrdinal && hasStreetWord) return full;

            changed = true;
            const suffix = ordinal || lithuanianOrdinalSuffix(number);
            const streetPart = streetWord ? streetWord.trim() : 'g.';
            return `${prefix}${sodWord} ${number}-${suffix} ${streetPart} ${house}`;
        });

        if (!changed) return null;
        return expanded.replace(/\s+/g, ' ').trim();
    }

    // Išskleista užklausa -> { sodWord, streetNumber, ordinal, streetWord, house }
    function parseExpandedSoduAddress(query) {
        const match = String(query || '').match(
            /([^\s,.;]*sod[^\s,.;]*)\s+(\d{1,3})-([a-z]+)\s+((?:g\.?|gatv[eė]s?))\s+(\d{1,4}[a-z]?)/i
        );
        if (!match) return null;
        return {
            sodWord: match[1],
            streetNumber: match[2],
            ordinal: match[3],
            streetWord: match[4],
            house: match[5]
        };
    }

    // Photon kai kada sukeičia gatvės ir namo numerius, jei ieškomos
    // gatvės nėra. Toks rezultatas yra klaidinantis.
    function isSwappedSoduSuggestion(address, suggestion) {
        const streetMatch = String(suggestion.street || '').match(/(\d{1,3})\s*-(?:oji|ioji|osios|asis)/i);
        if (!streetMatch) return false;
        return streetMatch[1] === address.house
            && normalizeSearchText(suggestion.house || '') === normalizeSearchText(address.streetNumber);
    }

    function buildGeneralSoduQuery(address) {
        return `${address.sodWord} ${address.streetNumber}-${address.ordinal} ${address.streetWord} ${address.house}`;
    }

    // "gatvė" Nominatim nesupranta, todėl pakeičiame į OSM santrumpą "g."
    function normalizeStreetAbbreviations(value) {
        // \b JS neveikia po lietuviškos "ė", todėl ribas nurodome rankiniu būdu
        return String(value || '')
            .replace(/(^|[\s,.;])gatv[eė]s?(?=$|[\s,.;])/gi, '$1g.')
            .replace(/(^|[\s,.;])aikšt[eė]s?(?=$|[\s,.;])/gi, '$1a.')
            .replace(/\bprospekt(as|o|a)?\b/gi, 'pr.')
            .replace(/\bplent(as|o|a)?\b/gi, 'pl.')
            .replace(/\bskver(as|o|a)?\b/gi, 'skv.')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function buildNominatimVariants(query) {
        const variants = [];
        const add = (value) => {
            const text = String(value || '').replace(/\s+/g, ' ').trim();
            if (!text) return;
            if (variants.some((variant) => normalizeSearchText(variant) === normalizeSearchText(text))) return;
            variants.push(text);
        };

        const expanded = expandSoduStreetNumber(query);
        add(normalizeStreetAbbreviations(expanded || query));
        add(normalizeStreetAbbreviations(query));
        return variants.slice(0, 2);
    }

    async function waitForNominatimSlot(signal) {
        const elapsed = Date.now() - lastNominatimRequestAt;
        const wait = Math.max(0, NOMINATIM_MIN_INTERVAL - elapsed);
        if (wait > 0) await delayWithSignal(wait, signal);
        lastNominatimRequestAt = Date.now();
    }

    async function fetchNominatimSuggestions(query, signal, bbox = LITHUANIA_BBOX) {
        const variants = buildNominatimVariants(query);

        for (const variant of variants) {
            await waitForNominatimSlot(signal);

            const url = `${NOMINATIM_SEARCH_URL}?format=json&q=${encodeURIComponent(variant)}`
                + '&countrycodes=lt&addressdetails=1&accept-language=lt'
                + `&limit=${MAX_SUGGESTIONS}&viewbox=${bbox}&bounded=1`;

            const response = await fetch(url, {
                signal,
                headers: { Accept: 'application/json' }
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);

            const data = await response.json();
            const items = (Array.isArray(data) ? data : [])
                .map(nominatimItemToSuggestion)
                .filter(Boolean);

            if (items.length) return items;
        }

        return [];
    }

    async function searchAddressSuggestions(query, signal, bbox = LITHUANIA_BBOX) {
        // "Sodų 18 10" aiškiname kaip "Sodų 18-oji g. 10"
        const expandedQuery = expandSoduStreetNumber(query);
        const primaryQuery = expandedQuery || query;
        let rankingQuery = primaryQuery;
        let photonItems = [];

        try {
            photonItems = await fetchPhotonSuggestions(primaryQuery, signal, 15, bbox);
        } catch (error) {
            if (error.name === 'AbortError') throw error;
            // Photon nepasiekiamas – bandome kitus variantus
        }

        // Jei sutrumpinta forma nieko nedavė, bandome originalią užklausą
        if (expandedQuery && !photonItems.length) {
            try {
                photonItems = await fetchPhotonSuggestions(query, signal, 15, bbox);
            } catch (error) {
                if (error.name === 'AbortError') throw error;
            }
        }

        // Jei visi rezultatai tik su sukeistais numeriais, vadinasi, tokios
        // gatvės konkrečioje sodų bendrijoje nėra. Bandome bendresnę užklausą.
        if (expandedQuery && photonItems.length) {
            const address = parseExpandedSoduAddress(expandedQuery);
            if (address && photonItems.every((item) => isSwappedSoduSuggestion(address, item))) {
                const generalQuery = buildGeneralSoduQuery(address);
                try {
                    const generalItems = await fetchPhotonSuggestions(generalQuery, signal, 30, bbox);
                    const relevantItems = generalItems.filter((item) => !isSwappedSoduSuggestion(address, item));
                    photonItems = relevantItems;
                    if (relevantItems.length) rankingQuery = generalQuery;
                } catch (error) {
                    if (error.name === 'AbortError') throw error;
                    photonItems = [];
                }
            }
        }

        // Praleista raidė gali sugadinti visą žodį (ypač pirmą).
        // Tokiu atveju kartojame be silpniausio žodžio ir sujungiame rezultatus.
        if (photonItems.length && !hasConfidentMatch(rankingQuery, photonItems)) {
            const relaxedQuery = buildRelaxedQuery(rankingQuery, photonItems);
            if (relaxedQuery) {
                try {
                    const relaxedItems = await fetchPhotonSuggestions(relaxedQuery, signal, 30, bbox);
                    photonItems = photonItems.concat(relaxedItems);
                } catch (error) {
                    if (error.name === 'AbortError') throw error;
                }
            }
        } else if (!photonItems.length) {
            const relaxedQuery = buildRelaxedQuery(rankingQuery, []);
            if (relaxedQuery) {
                try {
                    photonItems = await fetchPhotonSuggestions(relaxedQuery, signal, 30, bbox);
                } catch (error) {
                    if (error.name === 'AbortError') throw error;
                }
            }
        }

        if (photonItems.length) return rankSuggestions(rankingQuery, photonItems);

        const nominatimItems = await fetchNominatimSuggestions(query, signal, bbox);
        return rankSuggestions(rankingQuery, nominatimItems);
    }

    // Pirmiausia ieškome Vilniuje; jei nieko nėra – visoje Lietuvoje
    async function searchInServiceArea(query, signal) {
        const local = await searchAddressSuggestions(query, signal, VILNIUS_BBOX);
        if (local.length) return { items: local, outside: false };
        const national = await searchAddressSuggestions(query, signal, LITHUANIA_BBOX);
        return { items: national, outside: national.length > 0 };
    }

    function formatSuggestionDistance(km) {
        if (km < 1) return `${Math.round(km * 1000)} m`;
        return `${km < 10 ? km.toFixed(1) : Math.round(km)} km`;
    }

    function renderSuggestions(suggestionsBox, items, type, outside) {
        suggestionsBox.textContent = '';

        if (outside) {
            const note = document.createElement('div');
            note.className = 'suggestion-item suggestion-info';
            note.textContent = 'Vilniuje nerasta – rodomi rezultatai kituose miestuose';
            suggestionsBox.appendChild(note);
        }

        const bias = searchBiasPoint();
        items.forEach((item) => {
            const div = document.createElement('div');
            div.className = 'suggestion-item';
            div.setAttribute('role', 'option');

            const label = document.createElement('span');
            label.className = 'suggestion-label';
            label.innerHTML = titleHtml(item.label);
            div.appendChild(label);

            const distance = document.createElement('span');
            distance.className = 'suggestion-distance';
            distance.textContent = formatSuggestionDistance(distanceKm(bias, item));
            div.appendChild(distance);

            // mousedown vietoje click: įvesties laukas nepraranda fokuso telefone
            div.addEventListener('mousedown', (event) => event.preventDefault());
            div.addEventListener('click', () => {
                const input = document.getElementById(searchField(type).input);
                hideSuggestions();
                input.value = '';

                if (type === 'start') {
                    setStartPoint(item.label, item.lat, item.lng);
                    document.getElementById('address-input').focus();
                } else if (type === 'end') {
                    input.blur();
                    setEndPoint(item.label, item.lat, item.lng);
                } else {
                    const result = addAddressToList(item.label, item.lat, item.lng);
                    if (result === 'added') showToast(`Pridėta: ${item.label}`, 1800);
                    // Iškart galima vesti kitą adresą
                    input.focus();
                }
            });

            suggestionsBox.appendChild(div);
        });

        suggestionsBox.style.display = 'block';
    }

    async function fetchSuggestions(query, type) {
        const suggestionsBox = document.getElementById(searchField(type).box);
        if (!suggestionsBox) return;

        // Atšaukiame ankstesnę užklausą, kad pasenęs atsakymas neperrašytų naujo
        if (searchAbortController) searchAbortController.abort();
        searchAbortController = new AbortController();
        const { signal } = searchAbortController;

        showSuggestionMessage(suggestionsBox, 'Ieškoma…');

        try {
            const { items, outside } = await searchInServiceArea(query, signal);
            if (signal.aborted) return;

            if (!items.length) {
                showSuggestionMessage(suggestionsBox, 'Nieko nerasta. Patikslinkite adresą.');
                return;
            }
            renderSuggestions(suggestionsBox, items, type, outside);
        } catch (error) {
            if (error.name === 'AbortError' || signal.aborted) return;
            showSuggestionMessage(suggestionsBox, 'Nepavyko atlikti paieškos. Patikrinkite interneto ryšį.');
        }
    }

    function hideSuggestions() {
        document.querySelectorAll('.suggestions-box').forEach((box) => {
            box.style.display = 'none';
        });
    }

    // Uždarome pasiūlymus paspaudus už paieškos lauko ir Escape
    document.addEventListener('click', (event) => {
        if (!event.target.closest('.search-container')) hideSuggestions();
    });

    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') hideSuggestions();
    });

    // Rodyklės ↑/↓ pasirenka pasiūlymą, Enter – patvirtina (be pasirinkimo – pirmą)
    function handleSuggestionKeys(event, boxId) {
        const box = document.getElementById(boxId);
        if (!box || box.style.display === 'none') return;

        const options = Array.from(box.querySelectorAll('.suggestion-item[role="option"]'));
        if (!options.length) return;

        let index = options.findIndex((option) => option.classList.contains('is-active'));

        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const step = event.key === 'ArrowDown' ? 1 : -1;
            index = index === -1 ? (step === 1 ? 0 : options.length - 1)
                : (index + step + options.length) % options.length;
            options.forEach((option, i) => option.classList.toggle('is-active', i === index));
            options[index].scrollIntoView({ block: 'nearest' });
        } else if (event.key === 'Enter') {
            event.preventDefault();
            options[index === -1 ? 0 : index].click();
        }
    }

    document.getElementById('start-input')
        .addEventListener('keydown', (event) => handleSuggestionKeys(event, 'start-suggestions'));
    document.getElementById('end-input')
        .addEventListener('keydown', (event) => handleSuggestionKeys(event, 'end-suggestions'));
    document.getElementById('end-input').addEventListener('blur', closeEndInputIfEmpty);
    document.getElementById('address-input')
        .addEventListener('keydown', (event) => handleSuggestionKeys(event, 'suggestions'));

    // --- Sąrašo įklijavimas ---

    let importAbortController = null;

    function openBulkDialog() {
        const dialog = document.getElementById('bulk-dialog');
        const status = document.getElementById('bulk-status');
        status.hidden = true;
        status.textContent = '';
        dialog.showModal();
        setTimeout(() => document.getElementById('bulk-input').focus(), 60);
    }

    function closeBulkDialog() {
        if (importAbortController) importAbortController.abort();
        document.getElementById('bulk-dialog').close();
    }

    // "1. Pylimo 20" / "2) Gedimino 9" / "- Vokiečių 4" -> be numeracijos
    function parseBulkLines(text) {
        return String(text || '')
            .split(/\r?\n/)
            .map((line) => line.replace(/^\s*(?:\d{1,3}\s*[.)]|[-•*])\s*/, '').trim())
            .filter((line) => line.length >= 3);
    }

    async function importBulkAddresses(event) {
        event.preventDefault();
        if (isImporting) return;

        const textarea = document.getElementById('bulk-input');
        const status = document.getElementById('bulk-status');
        const submit = document.getElementById('bulk-submit');
        const lines = parseBulkLines(textarea.value);

        if (!lines.length) {
            status.hidden = false;
            status.textContent = 'Įklijuokite bent vieną adresą.';
            return;
        }

        isImporting = true;
        importAbortController = new AbortController();
        const { signal } = importAbortController;
        submit.disabled = true;
        textarea.readOnly = true;
        status.hidden = false;
        status.classList.remove('is-error');

        const notFound = [];
        let added = 0;
        let duplicates = 0;

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            status.textContent = `Ieškoma ${i + 1} / ${lines.length}: ${line}`;
            try {
                const { items } = await searchInServiceArea(line, signal);
                const best = items[0];
                if (!best) {
                    notFound.push(line);
                    continue;
                }
                const result = addAddressToList(best.label, best.lat, best.lng, { silent: true });
                if (result === 'added') added++;
                else duplicates++;
            } catch (error) {
                if (error.name === 'AbortError' || signal.aborted) break;
                notFound.push(line);
            }
        }

        isImporting = false;
        importAbortController = null;
        submit.disabled = false;
        textarea.readOnly = false;
        if (signal.aborted) return;

        if (added) fitMapToPoints();
        textarea.value = notFound.join('\n');

        const parts = [`Pridėta: ${added}`];
        if (duplicates) parts.push(`jau buvo sąraše: ${duplicates}`);
        if (notFound.length) {
            parts.push(`nerasta: ${notFound.length}`);
            status.textContent = `${parts.join(', ')}. Nerastus adresus pataisykite žemiau ir spauskite „Pridėti“ dar kartą.`;
            status.classList.add('is-error');
        } else {
            document.getElementById('bulk-dialog').close();
            showToast(`${parts.join(', ')}.`, 3500);
        }
    }

    // --- Nustatymų langas ---

    function closeDialogOnBackdrop(dialog, onClose) {
        dialog.addEventListener('click', (event) => {
            if (event.target === dialog) onClose();
        });
    }

    closeDialogOnBackdrop(document.getElementById('settings-dialog'), closeSettingsDialog);
    closeDialogOnBackdrop(document.getElementById('bulk-dialog'), closeBulkDialog);
    document.getElementById('settings-form').addEventListener('submit', saveOrsKey);
    document.getElementById('bulk-form').addEventListener('submit', importBulkAddresses);

    // --- Tempimas sąraše ---

    Sortable.create(document.getElementById('address-list'), {
        handle: '.drag-handle',
        animation: 150,
        onEnd: afterListChange
    });

    // Пошаговое управление GPS: 1-й клик (Старт), 2-й клик (LIVE), 3-й клик (Выключение)
    // Пошаговое управление GPS (Строго 1 нажатие = 1 действие)
function findMyLocation() {
    if (!navigator.geolocation) {
        alert("Jūsų naršyklė nepalaiko GPS funkcijos.");
        return;
    }

    switch (gpsState) {
        case 0:
            // === ШАГ 1: ПЕРВОЕ НАЖАТИЕ — Одиночный Старт ===
            setGpsButtonState('loading');

            navigator.geolocation.getCurrentPosition(
                (position) => {
                    const lat = position.coords.latitude;
                    const lng = position.coords.longitude;
                    const title = 'Mano vieta';
                    
                    setStartPoint(title, lat, lng);
                    
                    // Строго переключаем на шаг 1
                    gpsState = 1;
                    setGpsButtonState('active');
                },
                (error) => {
                    resetGpsButton();
                    handleGpsError(error);
                },
                { enableHighAccuracy: true, timeout: 10000 }
            );
            break;

        case 1:
            // === ШАГ 2: ВТОРОЕ НАЖАТИЕ — Включение LIVE трекинга ===
            setGpsButtonState('loading');
            followUser = true;

            gpsWatchId = navigator.geolocation.watchPosition(
                (position) => {
                    const lat = position.coords.latitude;
                    const lng = position.coords.longitude;
                    const accuracy = Number.isFinite(position.coords.accuracy) ? position.coords.accuracy : null;
                    
                    lastGpsPosition = { lat, lng, at: Date.now() };
                    setGpsButtonState('live');

                    // Круг точности GPS
                    if (accuracy !== null) {
                        if (accuracyCircle === null) {
                            accuracyCircle = L.circle([lat, lng], {
                                radius: accuracy,
                                color: '#4285F4',
                                weight: 1,
                                fillColor: '#4285F4',
                                fillOpacity: 0.12
                            }).addTo(map);
                        } else {
                            accuracyCircle.setLatLng([lat, lng]);
                            accuracyCircle.setRadius(accuracy);
                        }
                    }

                    // Создаем или плавно передвигаем маркер машины
                    if (userLocationMarker === null) {
                        const driverIcon = createNumberIcon('<svg class="icon"><use href="#i-car"></use></svg>', 'driver-marker');
                        userLocationMarker = L.marker([lat, lng], { icon: driverIcon }).addTo(map)
                            .bindPopup(`
                                <div class="info-popup">
                                    <div class="info-popup__eyebrow">GPS</div>
                                    <div class="info-popup__title">Jūsų esama pozicija</div>
                                </div>
                            `, popupOptions());
                        followUser = true;
                        map.setView([lat, lng], 16); 
                    } else {
                        userLocationMarker.setLatLng([lat, lng]);
                        // Ведем карту за машиной, только если пользователь не сдвинул её сам
                        if (followUser) map.panTo([lat, lng]);
                    }
                },
                (error) => {
                    // Laikinas signalo praradimas (tunelis, pastatai) neturi išjungti LIVE režimo
                    if (error.code === error.TIMEOUT || error.code === error.POSITION_UNAVAILABLE) {
                        console.warn('[GPS] Laikinai nėra signalo:', error.message);
                        return;
                    }
                    resetGpsButton();
                    handleGpsError(error);
                },
                { enableHighAccuracy: true, timeout: 20000, maximumAge: 2000 }
            );

            // МГНОВЕННО переводим состояние кнопки в Шаг 2, 
            // чтобы следующее нажатие сразу уходило в отключение, 
            // не дожидаясь ответа от спутников
            gpsState = 2; 
            break;

        case 2:
            // === ШАГ 3: ТРЕТЬЕ НАЖАТИЕ — Полное отключение LIVE ===
            resetGpsButton();
            break;
    }
}

// Визуальное состояние GPS-кнопки: idle | loading | active | live
function setGpsButtonState(state) {
    const btn = document.getElementById('gps-btn');
    if (!btn) return;

    btn.classList.remove('is-active', 'is-live', 'is-loading');
    if (state !== 'idle') btn.classList.add(`is-${state}`);

    const labels = {
        idle: 'Nustatyti mano vietą',
        loading: 'Nustatoma vieta…',
        active: 'Įjungti GPS sekimą',
        live: 'Išjungti GPS sekimą'
    };
    const label = labels[state] || labels.idle;
    btn.title = label;
    btn.setAttribute('aria-label', label);
}

// Полный сброс GPS: останавливаем отслеживание, убираем маркер и круг точности
function resetGpsButton() {
    // Одозначно останавливаем слежение в системе телефона
    if (gpsWatchId !== null) {
        navigator.geolocation.clearWatch(gpsWatchId);
        gpsWatchId = null;
    }
    
    // Убираем машинку с карты
    if (userLocationMarker !== null) {
        map.removeLayer(userLocationMarker);
        userLocationMarker = null;
    }

    // Убираем круг точности GPS
    if (accuracyCircle !== null) {
        map.removeLayer(accuracyCircle);
        accuracyCircle = null;
    }

    followUser = true;
    lastGpsPosition = null;

    // Сбрасываем статус в ноль
    gpsState = 0;
    setGpsButtonState('idle');
}

// Функция вывода ошибок GPS
function handleGpsError(error) {
    switch(error.code) {
        case error.PERMISSION_DENIED:
            alert("Klaida: Jūs uždraudėte prieigą prie savo vietovės.");
            break;
        case error.POSITION_UNAVAILABLE:
            alert("Klaida: Nepavyko nustatyti vietos.");
            break;
        case error.TIMEOUT:
            alert("Klaida: Baigėsi vietos nustatymo laikas.");
            break;
        default:
            alert("Įvyko nežinoma GPS klaida.");
    }
}

    // Išjungiame puslapio mastelio keitimą telefone (Safari atveju)
    ['gesturestart', 'gesturechange', 'gestureend'].forEach((eventName) => {
        document.addEventListener(eventName, (event) => event.preventDefault(), { passive: false });
    });

    // iPhone (programa iš pradžios ekrano): uždarius klaviatūrą puslapis kartais lieka
    // pasislinkęs ir apačioje atsiranda tamsi juosta – grąžiname jį į vietą
    if (navigator.standalone === true) {
        document.addEventListener('focusout', () => {
            setTimeout(() => {
                if (!document.activeElement || document.activeElement === document.body) window.scrollTo(0, 0);
            }, 80);
        });
    }

    updateSettingsButtonState();
    try {
        if (localStorage.getItem('adpakas_map_hidden') === '1') setMapHidden(true);
    } catch (error) { /* nesvarbu */ }
    loadDataFromLocalStorage();
