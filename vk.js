(() => {
    const bridge = window.vkBridge;
    const launch = new URLSearchParams(location.search);
    const inVk = bridge && launch.get('vk_app_id') === '54950721' &&
        (window.parent !== window || bridge.isWebView());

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
        void send('VKWebAppInit').then(response => {
            initialized = response?.result === true;
            status = initialized && bridge.supports('VKWebAppShowNativeAds') ? 'available' : 'unavailable';
            void showBanner();
        });
    }
})();
