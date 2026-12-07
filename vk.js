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

    let initialized = false;
    window.snackVk = {
        language: inVk ? launch.get('vk_language') : null,
        safeArea: () => safeArea,
        status: () => status,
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
