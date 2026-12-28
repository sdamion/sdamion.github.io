(function initializeTdspRuntime() {
    const DETAIL_CACHE_TTL_MS = 2 * 60 * 1000;
    const detailCache = new Map();
    const requestHealth = new Map();
    let requestSequence = 0;
    let segmentedBarSequence = 0;

    function recordRequestHealth(key, sequence, failed) {
        const previous = requestHealth.get(key);
        if (previous && previous.sequence > sequence) return;
        requestHealth.delete(key);
        requestHealth.set(key, { sequence, failed });
        if (requestHealth.size > 500) requestHealth.delete(requestHealth.keys().next().value);
        if (failed || !previous?.failed) return;
        const translate = text => window.TDSPI18n?.translateText?.(text) || text;
        try {
            window.TDSPAlerts?.send(
                translate('Connection restored'),
                translate('Previously unavailable data is loading again.'),
                'tdsp-data-recovered',
                'recovery'
            );
        } catch (error) {
            console.warn('Recovery notification could not be displayed', error);
        }
    }
    const preloadObserver = 'IntersectionObserver' in window
        ? new IntersectionObserver(entries => {
            entries.forEach(entry => {
                if (!entry.isIntersecting) return;
                preloadObserver.unobserve(entry.target);
                entry.target.__tdspPreloadDetail?.();
            });
        }, { rootMargin: '160px 0px' })
        : null;

    function isLocalPreviewHostname(hostname) {
        const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
        if (!host) return false;
        if (host === 'localhost' || host.endsWith('.localhost')) return true;
        if (host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host)) return true;
        if (/^192\.168\.(?:1|4|50)\.\d{1,3}$/.test(host)) return true;
        return false;
    }

    async function fetchResponse(url, options = {}) {
        const response = await fetch(url, options);
        if (response.ok) return response;

        let detail = '';
        try {
            const payload = await response.json();
            detail = payload?.detail || payload?.error || '';
        } catch {
            detail = '';
        }
        const error = new Error(detail ? `HTTP ${response.status}: ${detail}` : `HTTP ${response.status}`);
        error.status = response.status;
        throw error;
    }

    async function fetchJson(url, options = {}) {
        const sequence = ++requestSequence;
        const key = String(url);
        const track = String(options.method || 'GET').toUpperCase() === 'GET';
        try {
            const response = await fetchResponse(url, options);
            const payload = await response.json();
            if (track) recordRequestHealth(key, sequence, false);
            return payload;
        } catch (error) {
            // Cancelled requests and input/authentication errors are not outages.
            if (track && error.name !== 'AbortError' && (!error.status || error.status >= 500)) {
                recordRequestHealth(key, sequence, true);
            }
            throw error;
        }
    }

    function loadDetail(key, loader, options = {}) {
        const cacheKey = String(key || '').trim();
        if (!cacheKey || typeof loader !== 'function') {
            return Promise.reject(new Error('A detail cache key and loader are required'));
        }

        const current = detailCache.get(cacheKey);
        const ttlMs = Number(options.ttlMs) > 0 ? Number(options.ttlMs) : DETAIL_CACHE_TTL_MS;
        if (
            options.force !== true
            && current
            && Date.now() - current.loadedAt < ttlMs
        ) {
            return current.promise;
        }

        const promise = Promise.resolve()
            .then(loader)
            .then(value => {
                detailCache.set(cacheKey, {
                    loadedAt: Date.now(),
                    promise: Promise.resolve(value)
                });
                return value;
            })
            .catch(error => {
                if (detailCache.get(cacheKey)?.promise === promise) detailCache.delete(cacheKey);
                throw error;
            });
        detailCache.set(cacheKey, { loadedAt: Date.now(), promise });
        return promise;
    }

    function loadScript(src, options = {}) {
        const scriptSrc = String(src || '').trim();
        if (!scriptSrc) {
            return Promise.reject(new Error('A script source is required'));
        }

        if (typeof options.ready === 'function') {
            const readyValue = options.ready();
            if (readyValue) return Promise.resolve(readyValue);
        }

        const cacheKey = `script:${scriptSrc}`;
        const current = detailCache.get(cacheKey);
        if (current) return current.promise;

        const selector = options.selector || (options.datasetKey ? `script[data-${options.datasetKey}]` : `script[src=\"${scriptSrc}\"]`);
        const promise = new Promise((resolve, reject) => {
            const resolveLoaded = script => {
                if (script instanceof HTMLElement) script.dataset.tdspLoaded = 'true';
                resolve(typeof options.ready === 'function' ? options.ready() : undefined);
            };
            const existing = document.querySelector(selector);
            if (existing) {
                if (existing.dataset.tdspLoaded === 'true') {
                    resolveLoaded(existing);
                    return;
                }
                existing.addEventListener('load', () => resolveLoaded(existing), { once: true });
                existing.addEventListener('error', reject, { once: true });
                return;
            }

            const script = document.createElement('script');
            script.src = scriptSrc;
            script.defer = options.defer !== false;
            if (options.datasetName) script.dataset[options.datasetName] = 'true';
            script.addEventListener('load', () => resolveLoaded(script), { once: true });
            script.addEventListener('error', reject, { once: true });
            document.head.appendChild(script);
        }).catch(error => {
            if (detailCache.get(cacheKey)?.promise === promise) detailCache.delete(cacheKey);
            throw error;
        });

        detailCache.set(cacheKey, { loadedAt: Date.now(), promise });
        return promise;
    }

    function bindDetailPreload(element, key, loader) {
        if (!(element instanceof HTMLElement)) return;
        const preload = () => {
            loadDetail(key, loader).catch(() => {});
        };
        element.__tdspPreloadDetail = preload;
        element.addEventListener('pointerenter', preload, { passive: true });
        element.addEventListener('focusin', preload);
        element.addEventListener('touchstart', preload, { passive: true });
        preloadObserver?.observe(element);
    }

    function normalizeSelectorList(selectors) {
        return Array.isArray(selectors) ? selectors.filter(Boolean) : [selectors].filter(Boolean);
    }

    function closestTarget(target, selector) {
        if (!selector) return null;
        const element = target instanceof Element ? target : target?.parentElement;
        return element?.closest?.(selector) || null;
    }

    function bindActivation(element, handler) {
        if (!(element instanceof Element) || typeof handler !== 'function') return;
        element.addEventListener('click', event => handler(event));
        if (element.matches('button, a[href], input, select, textarea, summary')) return;
        element.addEventListener('keydown', event => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            handler(event);
        });
    }

    function bindActionTrigger(element, handler, options = {}) {
        if (!(element instanceof Element) || typeof handler !== 'function') return;
        const datasetKey = options.datasetKey || 'actionBound';
        if (element.dataset[datasetKey] === 'true') return;
        element.dataset[datasetKey] = 'true';

        bindActivation(element, event => {
            if (options.preventDefault !== false) event?.preventDefault?.();
            if (options.stopPropagation !== false) event?.stopPropagation?.();
            if (options.focus !== false) element.focus({ preventScroll: true });
            try {
                handler(event);
            } catch (error) {
                if (typeof options.onError === 'function') {
                    options.onError(error);
                    return;
                }
                console.error(options.errorMessage || 'Action could not be completed.', error);
            }
        });
    }

    function bindMenuTrigger(element, handler, options = {}) {
        bindActionTrigger(element, handler, {
            datasetKey: 'menuBound',
            errorMessage: 'Menu could not be opened.',
            ...options
        });
    }

    function bindIntentLoad(selectors, loader, options = {}) {
        const selectorList = normalizeSelectorList(selectors);
        if (!selectorList.length || typeof loader !== 'function') return;
        const selector = selectorList.join(',');
        const events = Array.isArray(options.events) && options.events.length ? options.events : ['pointerdown', 'focusin'];

        events.forEach(eventName => {
            document.addEventListener(eventName, event => {
                if (closestTarget(event.target, selector)) loader();
            }, eventName === 'focusin' ? undefined : { passive: true });
        });
    }

    function bindViewportLoad(selectors, loader, options = {}) {
        const selectorList = normalizeSelectorList(selectors);
        if (!selectorList.length || typeof loader !== 'function' || !('IntersectionObserver' in window)) return;

        const targets = selectorList
            .map(selector => document.querySelector(selector))
            .filter(Boolean);
        if (!targets.length) return;

        const observer = new IntersectionObserver(entries => {
            if (!entries.some(entry => entry.isIntersecting)) return;
            observer.disconnect();
            loader();
        }, { rootMargin: options.rootMargin || '400px 0px' });

        targets.forEach(target => observer.observe(target));
    }

    function onReady(callback) {
        if (typeof callback !== 'function') return;
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', callback, { once: true });
            return;
        }
        callback();
    }

    function setStatusClasses(element, states = {}) {
        if (!element) return;
        element.classList.toggle('is-active', states.active === true);
        element.classList.toggle('is-warning', states.warning === true);
        element.classList.toggle('is-inactive', states.inactive === true);
    }

    function setBinaryStatusClasses(element, active) {
        setStatusClasses(element, {
            active: active === true,
            inactive: active === false
        });
    }

    function formatInteger(value, fallback = 'N/A') {
        const number = Number(value);
        return Number.isFinite(number) ? new Intl.NumberFormat('en-US').format(number) : fallback;
    }

    function formatCount(value, fallback = '0') {
        const number = Number(value);
        if (!Number.isFinite(number)) return fallback;
        return Math.max(0, Math.round(number)).toLocaleString('en-US');
    }

    function toFiniteNumber(value, fallback = 0) {
        const number = Number(value);
        return Number.isFinite(number) ? number : fallback;
    }

    function getCollectionLength(collection) {
        return collection?.length || 0;
    }

    function formatTimestamp(value, options = {}) {
        const date = value ? new Date(value) : null;
        if (!date || Number.isNaN(date.getTime())) return options.fallback ?? 'Never';
        return date.toLocaleString(options.locale, options.formatOptions);
    }

    function parseLovelaceBigInt(value) {
        try {
            return BigInt(String(value ?? '0'));
        } catch {
            return null;
        }
    }

    function formatLovelaceAmount(value, options = {}) {
        const lovelace = parseLovelaceBigInt(value);
        if (lovelace === null) return options.fallback || 'N/A';

        const decimals = Number.isInteger(options.fractionDigits) ? options.fractionDigits : 2;
        const wholeAda = lovelace / 1_000_000n;
        const fraction = lovelace % 1_000_000n;
        const numericValue = `${wholeAda}.${fraction.toString().padStart(6, '0')}`;
        return `₳ ${new Intl.NumberFormat('en-US', {
            minimumFractionDigits: decimals,
            maximumFractionDigits: decimals
        }).format(Number(numericValue))}`;
    }

    function getLovelaceAmount(record, keys = ['amount_lovelace', 'amount', 'lovelace']) {
        const source = keys.map(key => record?.[key]).find(value => value !== undefined && value !== null && value !== '');
        return parseLovelaceBigInt(source) ?? 0n;
    }

    function formatAdaFromLovelace(value, options = {}) {
        const number = Number(value);
        if (!Number.isFinite(number)) return options.fallback || 'N/A';
        const maximumFractionDigits = Number.isInteger(options.maximumFractionDigits)
            ? options.maximumFractionDigits
            : Math.abs(number / 1_000_000) >= 1 ? 0 : 2;
        return `₳ ${new Intl.NumberFormat('en-US', { maximumFractionDigits }).format(number / 1_000_000)}`;
    }

    function formatCompactAdaFromLovelace(value, options = {}) {
        const lovelace = Number(value);
        if (!Number.isFinite(lovelace)) return value;

        const ada = lovelace / 1_000_000;
        const absAda = Math.abs(ada);
        const fixedFractionDigits = Number.isInteger(options.fixedFractionDigits) ? options.fixedFractionDigits : null;
        const compactUnits = [
            { value: 1_000_000_000_000, suffix: 'T' },
            { value: 1_000_000_000, suffix: 'B' },
            { value: 1_000_000, suffix: 'M' },
            { value: 1_000, suffix: 'K' }
        ];

        for (const unit of compactUnits) {
            if (absAda >= unit.value) {
                const compactValue = ada / unit.value;
                const digits = fixedFractionDigits ?? (Math.abs(compactValue) >= 100 ? 0 : Math.abs(compactValue) >= 10 ? 1 : 2);
                const formattedValue = fixedFractionDigits === null
                    ? compactValue.toFixed(digits).replace(/\.0+$|(\.\d*[1-9])0+$/, '$1')
                    : compactValue.toFixed(digits);
                return `₳ ${formattedValue}${unit.suffix}`;
            }
        }

        return `₳ ${ada.toLocaleString('en-US', {
            minimumFractionDigits: fixedFractionDigits ?? 0,
            maximumFractionDigits: fixedFractionDigits ?? 2
        })}`;
    }

    function formatAdaText(value) {
        const text = String(value ?? '').trim();
        if (/^₳\s*/.test(text)) return text.replace(/^₳\s*/, '₳ ');
        return /\sADA$/i.test(text)
            ? `₳ ${text.replace(/\sADA$/i, '')}`
            : text;
    }

    function formatTileAdaFromLovelace(value, options = {}) {
        return formatAdaText(formatCompactAdaFromLovelace(value, options));
    }

    function getAdaUsdPrice() {
        const directPrice = Number(window.TDSPPrices?.getLatest?.()?.ada_usd);
        if (Number.isFinite(directPrice) && directPrice > 0) return directPrice;

        const priceText = String(document.getElementById('ada-price')?.textContent || '').replace(/[^0-9.]/g, '');
        const parsedPrice = Number(priceText);
        return Number.isFinite(parsedPrice) && parsedPrice > 0 ? parsedPrice : NaN;
    }

    function isMobileDevice(device = navigator) {
        const ua = device.userAgent || '';
        return device.userAgentData?.mobile === true
            || /Android|iPhone|iPad|iPod|Windows Phone|IEMobile|Mobile/i.test(ua)
            || (/MacIntel|Macintosh/i.test(`${device.platform || ''} ${ua}`) && device.maxTouchPoints > 1);
    }

    function formatAdaNumber(ada, locale = 'en-US') {
        return new Intl.NumberFormat(locale, { maximumFractionDigits: Math.abs(ada) >= 1 ? 0 : 2 }).format(ada);
    }

    function formatAdaUsdAmount(ada, usd = null) {
        const valid = value => typeof value === 'number' && Number.isFinite(value);
        const tone = value => !valid(value) || value === 0 ? '' : value < 0 ? 'negative' : 'positive';
        return {
            ada: valid(ada) ? `₳ ${formatAdaNumber(Math.abs(ada))}` : '—',
            usd: valid(usd) ? `≈ $${new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Math.abs(usd))}` : '',
            adaTone: tone(ada), usdTone: tone(usd)
        };
    }

    function createAdaUsdAmount(ada, usd = null) {
        const formatted = formatAdaUsdAmount(ada, usd);
        const amount = document.createElement('span');
        amount.className = 'pool-delegator-amount';
        amount.setAttribute('translate', 'no');
        for (const currency of ['ada', 'usd']) {
            if (!formatted[currency]) continue;
            const part = document.createElement(currency === 'usd' ? 'small' : 'span');
            if (currency === 'usd') part.className = 'pool-delegator-usd';
            part.dataset.amountTone = formatted[currency + 'Tone'];
            part.setAttribute('aria-label', `${formatted[currency + 'Tone'] || 'zero'} ${currency.toUpperCase()} ${formatted[currency]}`);
            part.textContent = formatted[currency];
            amount.appendChild(part);
        }
        return amount;
    }

    function formatDelegatorUsd(lovelace) {
        const price = getAdaUsdPrice();
        const ada = Number(lovelace) / 1_000_000;
        if (!Number.isFinite(price) || !Number.isFinite(ada)) return '';
        return formatAdaUsdAmount(ada, ada * price).usd;
    }

    function createDelegatorAmount(lovelace) {
        const ada = Number(lovelace) / 1_000_000;
        const price = getAdaUsdPrice();
        return createAdaUsdAmount(ada, Number.isFinite(price) ? ada * price : null);
    }

    function formatPercentageValue(value, options = {}) {
        const number = Number(value);
        if (!Number.isFinite(number)) return options.fallback || 'N/A';
        return `${new Intl.NumberFormat('en-US', {
            minimumFractionDigits: Number.isInteger(options.minimumFractionDigits) ? options.minimumFractionDigits : 0,
            maximumFractionDigits: Number.isInteger(options.maximumFractionDigits) ? options.maximumFractionDigits : 2
        }).format(number)}%`;
    }

    function formatRatioPercentage(value, options = {}) {
        const number = Number(value);
        if (!Number.isFinite(number)) return options.fallback ?? 'N/A';
        const scaledValue = number * (Number.isFinite(options.scale) ? options.scale : 1);
        const smallValueDigits = Number.isInteger(options.smallValueFractionDigits)
            && scaledValue > 0
            && scaledValue < 0.01
            ? options.smallValueFractionDigits
            : undefined;
        return formatPercentageValue(scaledValue, {
            minimumFractionDigits: Number.isInteger(options.minimumFractionDigits)
                ? options.minimumFractionDigits
                : smallValueDigits,
            maximumFractionDigits: Number.isInteger(options.maximumFractionDigits)
                ? options.maximumFractionDigits
                : smallValueDigits,
            fallback: options.fallback
        });
    }

    function setText(id, value) {
        const element = document.getElementById(id);
        if (element) {
            const text = String(value);
            const translated = window.TDSPI18n?.translateText?.(text) || text;
            if (element.textContent === translated && element.getAttribute('data-i18n-auto-original') === text) return;
            element.setAttribute('data-i18n-auto', '');
            element.setAttribute('data-i18n-auto-original', text);
            if (element.textContent !== translated) element.textContent = translated;
        }
    }

    async function copyText(value) {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(value);
            return;
        }

        const textArea = document.createElement('textarea');
        textArea.value = value;
        textArea.setAttribute('readonly', '');
        textArea.style.position = 'fixed';
        textArea.style.left = '-9999px';
        document.body.appendChild(textArea);
        textArea.select();
        document.execCommand('copy');
        textArea.remove();
    }

    function bindCopyButton(button, value, options = {}) {
        if (!(button instanceof HTMLElement)) return;
        button.addEventListener('keydown', event => event.stopPropagation());
        button.addEventListener('click', async event => {
            if (options.preventDefault !== false) event.preventDefault();
            if (options.stopPropagation !== false) event.stopPropagation();

            const originalLabel = button.textContent;
            const originalAriaLabel = button.getAttribute('aria-label') || '';
            const copyValue = typeof value === 'function' ? value(button, event) : value;

            try {
                if (!copyValue) {
                    if (options.skipEmpty === true) return;
                    throw new Error('Missing copy value');
                }
                await copyText(copyValue);
                button.textContent = options.copiedText || 'Copied';
                if (options.copiedAriaLabel) {
                    button.setAttribute('aria-label', options.copiedAriaLabel);
                } else if (originalAriaLabel) {
                    button.setAttribute('aria-label', originalAriaLabel.replace(/^Copy\b/, 'Copied'));
                }
            } catch {
                button.textContent = options.errorText || 'Copy failed';
            }

            window.setTimeout(() => {
                button.textContent = originalLabel;
                if (originalAriaLabel) button.setAttribute('aria-label', originalAriaLabel);
            }, Number(options.resetMs) > 0 ? Number(options.resetMs) : 1400);
        });
    }

    function createCopyButton(value, label, options = {}) {
        const button = document.createElement('button');
        button.className = options.className || 'pool-copy-icon-button';
        button.type = 'button';
        button.textContent = options.icon || '⧉';
        const ariaLabel = options.ariaLabel || `Copy ${label}`;
        button.setAttribute('aria-label', ariaLabel);
        if (options.title !== false) button.title = options.title || ariaLabel;
        bindCopyButton(button, value, options.bindOptions || {});
        return button;
    }

    function cleanTileText(value) {
        return String(value || '').replace(/\n{3,}/g, '\n\n').trim();
    }

    function shortenMiddle(value, options = {}) {
        const text = String(value || '').trim();
        const front = Number.isInteger(options.front) ? options.front : 20;
        const back = Number.isInteger(options.back) ? options.back : 10;
        const minLength = Number.isInteger(options.minLength) ? options.minLength : front + back + 4;
        if (text.length <= minLength) return text;
        return `${text.slice(0, front)}...${text.slice(-back)}`;
    }

    function createResponsiveIdentifier(value, options = {}) {
        const text = String(value || '').trim();
        const wrapper = document.createElement(options.tagName || 'span');
        wrapper.className = options.className || 'tdsp-responsive-identifier';
        wrapper.title = text;
        wrapper.dataset.fullValue = text;
        const full = document.createElement('span');
        full.className = 'tdsp-responsive-identifier-full';
        full.textContent = text;
        const short = document.createElement('span');
        short.className = 'tdsp-responsive-identifier-short';
        short.textContent = shortenMiddle(text, options.shortOptions || {});
        wrapper.append(full, short);
        return wrapper;
    }

    function adjustHexColor(color, percent) {
        const red = parseInt(color.substring(1, 3), 16);
        const green = parseInt(color.substring(3, 5), 16);
        const blue = parseInt(color.substring(5, 7), 16);
        const adjust = channel => Math.min(255, Math.max(0, channel + percent * 2.55));
        return `rgb(${Math.round(adjust(red))}, ${Math.round(adjust(green))}, ${Math.round(adjust(blue))})`;
    }

    function normalizeSearchText(value) {
        return String(value || '')
            .normalize('NFKD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLocaleLowerCase();
    }

    function getDelegatorWalletAddresses(delegator) {
        const candidates = [
            delegator?.registered_payment_address,
            delegator?.wallet_address,
            delegator?.payment_address,
            ...(Array.isArray(delegator?.payment_addresses) ? delegator.payment_addresses : []),
            ...(Array.isArray(delegator?.wallet_addresses) ? delegator.wallet_addresses : [])
        ];
        return [...new Set(candidates
            .map(address => String(address || '').trim())
            .filter(address => /^addr(?:_test)?1[0-9a-z]+$/i.test(address)))];
    }

    function getDelegatorSearchText(delegator) {
        return [
            delegator?.ada_handle,
            delegator?.stake_address,
            delegator?.stakeAddress,
            ...getDelegatorWalletAddresses(delegator)
        ].filter(Boolean).join(' ');
    }

    function formatReadableLabel(value, fallback = '') {
        return String(value || fallback)
            .replace(/([a-z])([A-Z])/g, '$1 $2')
            .replace(/_/g, ' ');
    }

    function createSmallText(text, options = {}) {
        const element = document.createElement(options.tagName || 'p');
        element.className = options.className || 'small-text';
        const value = String(text || '');
        setAutoTranslatedText(element, value);
        return element;
    }

    function setAutoTranslatedText(element, text) {
        if (!(element instanceof HTMLElement)) return;
        const value = cleanTileText(String(text || ''));
        element.setAttribute('data-i18n-auto', '');
        element.setAttribute('data-i18n-auto-original', value);
        element.textContent = cleanTileText(window.TDSPI18n?.translateText?.(value) || value);
    }

    function setAutoTranslatedAriaLabel(element, text) {
        if (!(element instanceof HTMLElement)) return;
        const value = cleanTileText(String(text || ''));
        element.setAttribute('data-i18n-aria-label-auto', '');
        element.setAttribute('data-i18n-aria-label-original', value);
        element.setAttribute('aria-label', window.TDSPI18n?.translateText?.(value) || value);
    }

    function createSegmentedBar({ segments = [], total, tagName = 'div',
        className = 'governance-vote-bar', trackClassName = 'governance-vote-bar-track',
        fillClassName = 'governance-vote-bar-fill', legendClassName = 'governance-vote-bar-label',
        extraLabels = [], legendText, ariaLabel } = {}) {
        const safeValue = value => Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0;
        const rows = segments.map(segment => ({ ...segment, value: safeValue(segment.value) }));
        const denominator = total === undefined ? rows.reduce((sum, row) => sum + row.value, 0) : safeValue(total);
        const bar = document.createElement(tagName);
        bar.className = className;
        const track = document.createElement(tagName);
        track.className = trackClassName;
        track.setAttribute('role', 'img');
        if (ariaLabel) setAutoTranslatedAriaLabel(track, ariaLabel);
        rows.forEach(row => {
            const fill = document.createElement('span');
            fill.className = `${fillClassName} ${row.className || ''}`.trim();
            fill.style.flexBasis = `${denominator > 0 ? Math.min(100, (row.value / denominator) * 100) : 0}%`;
            track.appendChild(fill);
        });
        const legend = document.createElement('span');
        legend.className = `tdsp-bar-legend ${legendClassName}`;
        legend.id = `tdsp-bar-legend-${++segmentedBarSequence}`;
        if (!ariaLabel) track.setAttribute('aria-labelledby', legend.id);
        if (legendText !== undefined) setAutoTranslatedText(legend, legendText);
        else [...rows, ...extraLabels].filter(row => row.label).forEach((row, index) => {
            if (index) legend.appendChild(document.createTextNode(' \u2022 '));
            const item = document.createElement('span');
            item.className = row.labelClassName || '';
            if (row.detail !== undefined) {
                const text = document.createElement('span');
                setAutoTranslatedText(text, row.label);
                item.append(text, document.createTextNode(` ${row.detail}`));
            } else setAutoTranslatedText(item, row.label);
            legend.appendChild(item);
        });
        bar.append(track, legend);
        return bar;
    }

    function appendUniversalTileContent(container, options = {}) {
        if (!(container instanceof HTMLElement)) return;

        const title = document.createElement('strong');
        title.className = options.titleClassName || 'governance-title';
        setAutoTranslatedText(title, options.title || 'Untitled');
        container.appendChild(title);

        if (options.primaryNode instanceof Node) {
            container.appendChild(options.primaryNode);
        } else if (options.primaryText) {
            const primary = document.createElement('span');
            primary.className = options.primaryClassName || 'governance-card-detail governance-treasury-withdrawal-amount';
            setAutoTranslatedText(primary, options.primaryText);
            container.appendChild(primary);
        }

        const context = (options.contextItems || []).filter(Boolean).join(' • ');
        if (context) {
            const contextLine = document.createElement('span');
            contextLine.className = 'governance-card-detail governance-funding-card-context';
            setAutoTranslatedText(contextLine, context);
            container.appendChild(contextLine);
        }

        if (options.proposer) {
            const proposer = document.createElement('span');
            proposer.className = 'governance-card-detail governance-funding-card-proposer';
            const label = window.TDSPI18n?.translateText?.('Proposer') || 'Proposer';
            proposer.textContent = `${label}: ${cleanTileText(options.proposer)}`;
            container.appendChild(proposer);
        }

        (options.detailItems || []).filter(Boolean).forEach(item => {
            if (item instanceof Node) {
                container.appendChild(item);
                return;
            }
            const detailText = cleanTileText(item?.text || item);
            if (!detailText) return;
            const detail = document.createElement('span');
            detail.className = item?.className || 'governance-card-detail';
            setAutoTranslatedText(detail, detailText);
            container.appendChild(detail);
        });
    }

    function createUniversalOverlayRow({ title = '', titleClassName = '', details = [], rowClassName = '', contentClassName = '' } = {}) {
        const row = document.createElement('div');
        row.className = rowClassName || 'pool-delegator-row governance-menu-card';

        const content = document.createElement('div');
        content.className = contentClassName || 'pool-delegator-content';

        if (title) {
            appendUniversalTileContent(content, {
                title,
                titleClassName: titleClassName || 'pool-delegator-address',
                detailItems: details.map(detail => (
                    detail instanceof Node ? detail : {
                        text: detail,
                        className: 'pool-delegator-address'
                    }
                ))
            });
        } else {
            details.filter(Boolean).forEach(detail => {
                if (detail instanceof Node) {
                    content.appendChild(detail);
                    return;
                }
                const text = document.createElement('span');
                text.className = 'pool-delegator-address';
                setAutoTranslatedText(text, detail);
                content.appendChild(text);
            });
        }

        row.appendChild(content);
        return row;
    }

    function normalizeUniversalTileLabels(root = document) {
        const tileSelector = '.governance-menu-card, .pool-summary-clickable';
        root.querySelectorAll?.(tileSelector).forEach(tile => {
            if (!(tile instanceof HTMLElement)) return;
            tile.querySelectorAll(':scope > strong:not([data-i18n]), :scope > span:not([data-i18n])').forEach(label => {
                if (!(label instanceof HTMLElement)) return;
                if (label.children.length > 0) return;
                setAutoTranslatedText(label, label.getAttribute('data-i18n-auto-original') || label.textContent || '');
            });
        });
    }

    function resizeTextarea(input) {
        input.style.height = 'auto';
        const style = window.getComputedStyle(input);
        const minimum = parseFloat(style.minHeight) || 128;
        const maximum = parseFloat(style.maxHeight) || 240;
        const border = (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.borderBottomWidth) || 0);
        input.style.height = `${Math.max(minimum, Math.min(input.scrollHeight + border, maximum))}px`;
    }

    onReady(() => {
        normalizeUniversalTileLabels();
        document.addEventListener('input', event => {
            if (event.target.matches?.('textarea[data-auto-size]')) resizeTextarea(event.target);
        });
        window.addEventListener('resize', () => {
            document.querySelectorAll('textarea[data-auto-size]').forEach(resizeTextarea);
        });
    });

    function createWalletConnectBox({ prompt = '', id = '', content = [] } = {}) {
        const box = document.createElement('section');
        box.className = 'wallet-connect-box';
        if (id) box.id = id;
        const message = document.createElement('p');
        message.className = 'wallet-connect-prompt';
        message.textContent = prompt;
        message.setAttribute('data-i18n-auto', '');
        message.setAttribute('data-i18n-auto-original', prompt);
        const body = document.createElement('div');
        body.className = 'wallet-connect-content';
        body.append(...content);
        box.append(message, body);
        window.TDSPI18n?.applyTranslations?.(box);
        return { box, body };
    }

    function filterMarkedRows(rows, hideMarked, isMarked) {
        return hideMarked ? rows.filter(row => !isMarked(row)) : rows;
    }

    window.TDSPRuntime = Object.freeze({
        setAutoTranslatedText,
        setAutoTranslatedAriaLabel,
        createSegmentedBar,
        filterMarkedRows,
        createWalletConnectBox,
        isLocalPreview: window.TDSPSiteConfig?.proxyApi === true || isLocalPreviewHostname(window.location.hostname),
        fetchResponse,
        fetchJson,
        loadDetail,
        loadScript,
        bindDetailPreload,
        closestTarget,
        bindActionTrigger,
        bindMenuTrigger,
        bindIntentLoad,
        bindViewportLoad,
        onReady,
        resizeTextarea,
        setStatusClasses,
        setBinaryStatusClasses,
        formatInteger,
        formatCount,
        toFiniteNumber,
        getCollectionLength,
        formatTimestamp,
        formatLovelaceAmount,
        getLovelaceAmount,
        formatAdaFromLovelace,
        formatCompactAdaFromLovelace,
        formatTileAdaFromLovelace,
        getAdaUsdPrice,
        formatDelegatorUsd,
        isMobileDevice,
        formatAdaUsdAmount,
        formatAdaNumber,
        createAdaUsdAmount,
        createDelegatorAmount,
        formatPercentageValue,
        formatRatioPercentage,
        setText,
        bindCopyButton,
        createCopyButton,
        createSmallText,
        shortenMiddle,
        createResponsiveIdentifier,
        adjustHexColor,
        normalizeSearchText,
        getDelegatorWalletAddresses,
        getDelegatorSearchText,
        formatReadableLabel,
        appendUniversalTileContent,
        createUniversalOverlayRow,
        normalizeUniversalTileLabels
    });
}());
