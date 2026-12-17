(() => {
    const bridge = window.vkBridge;
    const launch = new URLSearchParams(location.search);
    const inVk = bridge && launch.get('vk_app_id') === '54950721' &&
        (window.parent !== window || bridge.isWebView());
    const mobileVk = inVk && (bridge.isWebView() || (launch.get('vk_platform') || '').startsWith('mobile_'));
    // Mobile placement uses VK's controls over the game window.
    const overlayHeight = mobileVk ? 56 : 0;
    let vkInsets;
    let safeArea;

    const insetProbe = document.createElement('div');
    insetProbe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;' +
        'padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) ' +
        'env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)';
    document.body.appendChild(insetProbe);

    function updateSafeArea() {
        const css = getComputedStyle(insetProbe);
        const width = Math.max(1, innerWidth);
        const height = Math.max(1, innerHeight);
        function inset(edge, padding) {
            let host = vkInsets?.[edge];
            // VK can report the software keyboard height as the bottom inset.
            if (!Number.isFinite(host) || (edge === 'bottom' && host > 150)) host = 0;
            return Math.max(0, host, parseFloat(padding) || 0);
        }
        safeArea = JSON.stringify([
            Math.min(.25, inset('left', css.paddingLeft) / width),
            Math.min(.25, inset('right', css.paddingRight) / width),
            Math.min(.25, inset('bottom', css.paddingBottom) / height),
            Math.min(.35, (inset('top', css.paddingTop) + overlayHeight) / height),
        ]);
    }

    window.addEventListener('resize', updateSafeArea);
    updateSafeArea();

    let status = inVk ? 'pending' : 'unavailable';
    let ready = false;
    let bannerRequested = false;
    let adResult = '';

    async function send(method, parameters, timeout = 2500) {
        let timer;
        try {
            return await Promise.race([
                bridge.send(method, parameters),
                new Promise(resolve => { timer = setTimeout(resolve, timeout); }),
            ]);
        } catch {
            return undefined;
        } finally {
            clearTimeout(timer);
        }
    }

    async function showBanner() {
        if (!ready || !initialized || bannerRequested || !bridge.supports('VKWebAppShowBannerAd')) return;
        bannerRequested = true;
        // VK owns this bottom banner and reduces the viewport available to the canvas.
        await send('VKWebAppShowBannerAd', {
            banner_location: 'bottom',
            banner_align: 'center',
            height_type: 'compact',
            orientation: 'horizontal',
            layout_type: 'resize',
        });
    }

    async function showFullscreen(format) {
        const parameters = { ad_format: format };
        if (bridge.supports('VKWebAppCheckNativeAds')) {
            const available = await send('VKWebAppCheckNativeAds', parameters);
            if (available?.result !== true) {
                adResult = 'closed';
                return;
            }
        }
        const response = await send('VKWebAppShowNativeAds', parameters, 90000);
        adResult = format === 'reward' && response?.result === true ? 'earned' : 'closed';
    }

    // One whole Defold checkpoint per VK account. Only Defold can validate or
    // upgrade its contents. Keep the last confirmed value alongside offline edits.
    function checkpointStore() {
        const key = 'snackexpress_progress';
        const user = launch.get('vk_user_id');
        const legacy = 'snackexpress.progress';
        const scope = /^[1-9]\d*$/.test(user) ? legacy + '.vk.' + user : null;
        let pending = true, writable = false, mirror = false;
        let remote, local, base, current, dirty = false;
        let saving = false, timer, failures = 0;

        function parse(raw) {
            if (raw === '') return null;
            try {
                const item = JSON.parse(raw);
                if (item.v === 1 && Number.isSafeInteger(item.at) && item.at >= 0 &&
                    typeof item.data === 'string' && item.data.length) return item;
            } catch {}
            return undefined; // Corrupt or from a newer build.
        }

        function loadMirror() {
            if (!scope) return;
            try {
                const raw = localStorage.getItem(scope);
                if (raw !== null) {
                    const record = JSON.parse(raw);
                    if (typeof record.current !== 'string' ||
                        (record.base !== null && (typeof record.base !== 'string' || parse(record.base) === undefined))) return;
                    local = parse(record.current);
                    if (!local) return;
                    base = record.base;
                } else {
                    // Claim the previous browser-only save once. Leave the original intact.
                    const old = localStorage.getItem(legacy);
                    if (old && !localStorage.getItem(legacy + '.owner')) {
                        localStorage.setItem(legacy + '.owner', user);
                    }
                    if (old && localStorage.getItem(legacy + '.owner') === user) {
                        local = {v:1, at:0, data:old};
                    }
                    // No confirmed baseline yet. An offline first launch must
                    // never supersede an existing VK game on the next launch.
                    base = null;
                }
                mirror = true;
            } catch {}
        }

        async function restore(initialized) {
            try {
                loadMirror();
                if (!initialized) return;
                const response = await send('VKWebAppStorageGet', {keys:[key]}, 4000);
                const rows = response?.keys;
                if (Array.isArray(rows) && rows.length === 1 && rows[0]?.key === key &&
                    typeof rows[0].value === 'string') remote = parse(rows[0].value);
            } finally {
                pending = false;
            }
        }

        function persist() {
            if (!mirror || !current) return;
            try {
                localStorage.setItem(scope, JSON.stringify({current:JSON.stringify(current), base}));
            } catch { mirror = false; }
        }

        function schedule(delay) {
            if (!timer && dirty && writable && !saving) timer = setTimeout(flush, delay);
        }

        async function flush() {
            clearTimeout(timer);
            timer = undefined;
            if (!dirty || !writable || saving) return;
            saving = true;
            const value = JSON.stringify(current);
            const response = await send('VKWebAppStorageSet', {key, value}, 6000);
            saving = false;
            if (response?.result === true) {
                base = value;
                dirty = JSON.stringify(current) !== value;
                failures = 0;
                persist();
                schedule(600);
            } else if (++failures <= 3) {
                schedule(2000 * 2 ** (failures - 1));
            }
        }

        function select(validRemote, validLocal, remotePlayed, localPlayed) {
            writable = remote === null || !!remote && validRemote;
            if (local && !validLocal) mirror = false;
            const cloud = validRemote ? remote : null;
            const confirmed = cloud ? JSON.stringify(cloud) : '';
            // A sound-only checkpoint must not replace actual gameplay. If
            // both games have progress, use VK unless recovering offline edits.
            const unsent = validLocal && base != null && JSON.stringify(local) !== base;
            const useLocal = validLocal && (!cloud || (remotePlayed !== localPlayed
                ? localPlayed : unsent && (base === confirmed || local.at > cloud.at)));
            current = useLocal ? local : cloud;
            if (writable) base = confirmed;
            dirty = !!current && JSON.stringify(current) !== base;
            persist();
            if (dirty) void flush();
            if (current) return useLocal ? 'local' : 'remote';
            return (remote || local || (!mirror && !writable)) ? 'protected' : 'empty';
        }

        function save(data) {
            if (current?.data === data) return;
            current = {v:1, at:Date.now(), data};
            dirty = true;
            persist();
            schedule(600);
        }

        function state() {
            if (!writable || failures) return mirror ? 'local' : 'protected';
            if (dirty) return 'saving';
            return current ? 'synced' : 'connected';
        }

        document.addEventListener('visibilitychange', () => { if (document.hidden) void flush(); });
        window.addEventListener('pagehide', flush);
        return {restore, pending:() => pending, read:() => JSON.stringify({
            remote:remote?.data, local_save:local?.data,
        }), select, save, flush, state};
    }

    const progress = inVk ? checkpointStore() : null;
    let initialized = false;
    let sharing = false;
    window.snackVk = {
        progress,
        language: inVk ? launch.get('vk_language') : null,
        safeArea: () => safeArea,
        status: () => status,
        canShare: () => initialized && bridge.supports('VKWebAppShare'),
        async share() {
            if (sharing || adResult === 'pending' || !this.canShare()) return;
            sharing = true;
            try {
                // Never share the signed launch URL or the player's VK parameters.
                await send('VKWebAppShare', {link:'https://vk.ru/app54950721'}, 60000);
            } finally {
                sharing = false;
            }
        },
        ready() {
            ready = true;
            void showBanner();
        },
        request(format) {
            if (status !== 'available' || adResult || (format !== 'reward' && format !== 'interstitial')) return false;
            adResult = 'pending';
            void showFullscreen(format);
            return true;
        },
        takeResult() {
            const result = adResult;
            if (result !== 'pending') adResult = '';
            return result;
        },
    };
    if (inVk) {
        bridge.subscribe(({detail}) => {
            if ((detail.type === 'VKWebAppUpdateConfig' || detail.type === 'VKWebAppUpdateInsets') && detail.data?.insets) {
                vkInsets = detail.data.insets;
                updateSafeArea();
            }
        });
        void send('VKWebAppInit').then(response => {
            initialized = response?.result === true;
            void progress.restore(initialized);
            status = initialized && bridge.supports('VKWebAppShowNativeAds') ? 'available' : 'unavailable';
            if (initialized && mobileVk && !vkInsets) {
                void send('VKWebAppGetConfig').then(config => {
                    if (!vkInsets && config?.insets) {
                        vkInsets = config.insets;
                        updateSafeArea();
                    }
                });
            }
            void showBanner();
        });
    }
})();
