#!/usr/bin/env python3
"""
Playwright E2E & responsive visual audit for Payung ZEC:
1. Fallback mode (NoirWallet not installed): live BSC Testnet depositHash, ZIP-321 URI + SVG QR, install link, Payung pays.
2. Injected NoirWallet v2.3.0 browser extension: live detection, connect, balance, shielded TAZ payment, and mainnet guard.
3. Live ZecProofDesk + ZcashHeaderChain trustless SPV verification on /app and /proof (wallet-free, real BSC Testnet RPC).
4. Desktop (1440x900) and mobile (390x844, 375x812) audit across /, /app, /proof, /docs with zero console errors,
   zero horizontal overflow, and zero em-dashes in rendered DOM.
"""
import json
import os
import re
import subprocess
import sys
import time
import urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
PORT = int(os.environ.get("E2E_PORT", "4173"))
BASE = f"http://127.0.0.1:{PORT}"
SHOT_DIR = Path(os.environ.get("E2E_SHOT_DIR", "")) if os.environ.get("E2E_SHOT_DIR") else None

NOIR_INIT_SCRIPT = """
((opts) => {
  const listeners = new Map();
  const calls = [];
  window.__noirCalls = calls;
  const zp = {
    request: async ({ method, params }) => {
      calls.push({ method, params: params || [] });
      if (method === "zcash_requestAccounts" || method === "zcash_getAccounts") {
        return {
          transparent: opts.transparent,
          shielded: opts.shielded,
          accounts: [{ id: "sim:0", label: "Test Account", walletId: "sim", accountId: "0", addresses: { transparent: opts.transparent, shielded: opts.shielded } }],
        };
      }
      if (method === "zcash_getBalance") {
        return { transparent: "0", shielded: opts.balance, total: opts.balance, spendable: opts.balance, available: opts.balance, accounts: [] };
      }
      if (method === "zcash_sendTransaction") {
        window.__noirLastSend = params && params[0];
        return opts.txid;
      }
      if (method === "zcash_disconnect") return null;
      throw new Error("Unsupported method " + method);
    },
    on(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev).add(fn);
      return zp;
    },
    removeListener(ev, fn) {
      listeners.get(ev)?.delete(fn);
      return zp;
    },
    disconnect: async () => undefined,
  };
  Object.defineProperty(window, "noirwallet", {
    value: Object.freeze({ isNoirWallet: true, version: opts.version, request: zp.request, zcash: Object.freeze(zp) }),
    writable: false,
    configurable: false,
    enumerable: true,
  });
  window.dispatchEvent(new Event("noirwallet#initialized"));
})
"""


def wait_server(url: str, timeout: float = 20.0):
    end = time.time() + timeout
    while time.time() < end:
        try:
            with urllib.request.urlopen(url, timeout=2) as r:
                if r.status == 200:
                    return
        except Exception:
            time.sleep(0.25)
    raise RuntimeError(f"Preview server did not start at {url}")


def mock_relay(page):
    def handle(route):
        if route.request.method == "GET":
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({"on": True, "zec": True, "spv": True, "address": "0x0000000000000000000000000000000000001234"}),
            )
        else:
            body = json.loads(route.request.post_data or "{}")
            job = body.get("job")
            if job == "ticket":
                route.fulfill(status=200, content_type="application/json", body=json.dumps({"state": "waiting", "desk": body.get("desk", "zecdesk")}))
            else:
                route.fulfill(status=200, content_type="application/json", body=json.dumps({"ok": True}))

    page.route("**/api/relay", handle)

    def handle_spv_sync(route):
        if route.request.method == "GET":
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({
                    "chainId": 97,
                    "headerChain": "0xcfc8ac7fbea02bd61fa6538682ece6997a58351a",
                    "proofDesk": "0x29979da4625604236e99576e2c2a6d9ff65d00ea",
                    "checkpointHeight": 4784071,
                    "onChainTipHeight": 4784089,
                    "onChainTipExplorerHash": "000013fdd481862d4dd53897f37b69a635f04b2d4599d992d82012a7ee7b0353",
                    "zcashNetworkTipHeight": 4784120,
                    "blocksBehind": 31,
                    "nextBatch": {"fromHeight": 4784090, "toHeight": 4784109, "count": 20, "blocksBehind": 31},
                    "estimatedGasPerHeader": 413000,
                    "relayerConfigured": False,
                }),
            )
        else:
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({
                    "broadcast": False,
                    "to": "0xcfc8ac7fbea02bd61fa6538682ece6997a58351a",
                    "calldata": "0xef7fa71b" + "00" * 100,
                    "count": 5,
                    "fromHeight": 4784090,
                    "toHeight": 4784094,
                    "headersBytes": 5 * 1487,
                }),
            )

    page.route("**/api/spv-sync", handle_spv_sync)


def open_zec_pay_step(page):
    page.goto(f"{BASE}/app", wait_until="networkidle")
    page.get_by_role("button", name="Make my tickets").click()
    page.get_by_role("button", name="Skip, it’s test money").click()
    page.get_by_role("radio", name="Test ZEC").click()
    # Wait for live BSC Testnet ZecDesk.depositHash + orderSalt read
    page.locator("[data-zcash-uri]").wait_for(state="visible", timeout=25_000)


def check_page_health(page, label: str, console_errors: list, page_errors: list):
    assert not page_errors, f"[{label}] uncaught page errors: {page_errors}"
    assert not console_errors, f"[{label}] console errors: {console_errors}"
    overflow = page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
    assert overflow <= 1, f"[{label}] horizontal overflow detected: {overflow}px"
    em_dash = page.evaluate("() => document.body.innerText.includes('\\u2014')")
    assert not em_dash, f"[{label}] em-dash found in rendered DOM"


def launch_browser(p):
    for kwargs in ({"headless": True}, {"headless": True, "channel": "chrome"}, {"headless": True, "channel": "msedge"}):
        try:
            return p.chromium.launch(**kwargs)
        except Exception:
            continue
    return p.chromium.launch(headless=True)


def main():
    if SHOT_DIR:
        SHOT_DIR.mkdir(parents=True, exist_ok=True)

    npm = "npm.cmd" if os.name == "nt" else "npm"
    server = subprocess.Popen(
        [npm, "run", "preview", "--", "--host", "127.0.0.1", "--port", str(PORT), "--strictPort"],
        cwd=str(ROOT),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    try:
        wait_server(BASE)
        with sync_playwright() as p:
            browser = launch_browser(p)

            # --- TEST 1: Judge Tour + Fallback mode (NoirWallet NOT installed) + live SPV on /app ---
            ctx1 = browser.new_context(viewport={"width": 1440, "height": 900})
            page1 = ctx1.new_page()
            c_err1, p_err1 = [], []
            page1.on("console", lambda m: c_err1.append(m.text) if m.type == "error" else None)
            page1.on("pageerror", lambda e: p_err1.append(str(e)))
            mock_relay(page1)

            page1.goto(f"{BASE}/app", wait_until="networkidle")
            # Verify prominent 3-step Zero-Wallet Judge Tour at top of /app
            tour = page1.locator("#judge-tour")
            tour.wait_for(state="visible", timeout=15_000)
            assert "Judge Tour (No Wallet Needed)" in tour.inner_text()
            tour.get_by_role("button", name="Verify Step 1 on-chain").click()
            page1.locator('[data-tour-result="1"]').wait_for(state="visible", timeout=25_000)
            tour.get_by_role("tab", name="2 On-Chain Equihash(200,9) SPV Proof").click()
            tour.get_by_role("button", name="Verify Step 2 in EVM").click()
            page1.locator('[data-tour-result="2"]').wait_for(state="visible", timeout=25_000)
            assert "Passed" in page1.locator('[data-tour-result="2"]').inner_text()
            tour.get_by_role("tab", name="3 Semaphore ZK Private Claim").click()
            tour.get_by_role("button", name="Verify Step 3 on-chain").click()
            page1.locator('[data-tour-result="3"]').wait_for(state="visible", timeout=25_000)
            assert "fresh unlinked address" in page1.locator('[data-tour-result="3"]').inner_text()

            open_zec_pay_step(page1)
            page1.wait_for_selector('[data-noir-state="missing"]', timeout=10_000)
            uri = page1.locator("[data-zcash-uri]").get_attribute("data-zcash-uri") or ""
            assert re.match(r"^zcash:t2[1-9A-HJ-NP-Za-km-z]{33}\?amount=\d+\.\d{8}&label=Payung%20ZEC&message=Order%200x[0-9a-fA-F]{8}$", uri), f"Unexpected ZIP-321 URI: {uri}"
            assert page1.locator(".qr-svg svg path").count() == 1, "QR SVG missing path"
            assert page1.get_by_role("button", name="No wallet? Payung pays").is_visible()
            assert page1.locator('a[href*="chromewebstore.google.com/detail/noir-wallet"]').first.is_visible()

            # Switch to Trustless SPV (ZecProofDesk.buyWithZecProof) checkout path
            page1.get_by_role("radio", name="ZecProofDesk (SPV)").click()
            page1.locator('[data-spv-checkout="true"]').wait_for(state="visible", timeout=15_000)
            spv_uri = page1.locator("[data-zcash-uri]").get_attribute("data-zcash-uri") or ""
            assert spv_uri.startswith("zcash:t2"), f"Unexpected SPV ZIP-321 URI: {spv_uri}"
            page1.get_by_role("button", name="Check ZecProofDesk.checkPayment live").click()
            page1.wait_for_function("() => document.querySelector('[data-spv-checkout]')?.innerText.includes('Verified live on ZecProofDesk')", timeout=25_000)
            # Switch back to ZecDesk 3-block fast-demo
            page1.get_by_role("radio", name="ZecDesk (3-block)").click()
            page1.locator('[data-zcash-uri]').wait_for(state="visible", timeout=15_000)

            # Elevated Primary Trustless SPV Verifier on /app
            spv_board = page1.locator("#spv-board")
            spv_board.wait_for(state="visible", timeout=20_000)
            page1.wait_for_function("() => document.querySelector('#spv-board')?.innerText.includes('4,784,089')", timeout=25_000)
            # Verify batch board explanation if an earlier batch awaits settlement
            page1.locator("#batch h3").wait_for(state="visible", timeout=20_000)
            history_text = page1.locator(".history-col").inner_text()
            if "Awaiting oracle settlement" in history_text:
                assert not page1.locator("#history-note").is_hidden()
                assert "settles independently" in page1.locator("#history-note").inner_text()

            page1.get_by_role("button", name="Verify live SPV proof").click()
            page1.locator("#spv-board .spv-result").wait_for(state="visible", timeout=30_000)
            spv_text = page1.locator("#spv-board .spv-result").inner_text()
            assert "1487-byte header" in spv_text and "Sapling / Orchard shielded pool" in spv_text, f"Unexpected SPV result: {spv_text}"
            page1.locator('#spv-board [role="tab"]', has_text="fromShieldedPool(NO_INPUTS)").click()
            assert "0xA04B...3BA" in page1.locator("#spv-board .spv-breakdown-body").inner_text()
            if SHOT_DIR:
                page1.screenshot(path=str(SHOT_DIR / "desktop-app-fallback-spv.png"), full_page=True)
            check_page_health(page1, "app-fallback-1440", c_err1, p_err1)
            ctx1.close()
            print("PASS  E2E 1: Judge Tour + NoirWallet fallback mode + /app Primary SPV Verifier")

            # --- TEST 2: Injected NoirWallet v2.3.0 live connect + shielded payment ---
            ctx2 = browser.new_context(viewport={"width": 1440, "height": 900})
            page2 = ctx2.new_page()
            c_err2, p_err2 = [], []
            page2.on("console", lambda m: c_err2.append(m.text) if m.type == "error" else None)
            page2.on("pageerror", lambda e: p_err2.append(str(e)))
            tx_hex = "a1" * 32
            page2.add_init_script(
                f"({NOIR_INIT_SCRIPT})({json.dumps({'version': '2.3.0', 'transparent': 'tmPayungTest0001', 'shielded': 'utest1payungshieldedtestaddr0001', 'balance': '0.42', 'txid': tx_hex})});"
            )
            mock_relay(page2)

            open_zec_pay_step(page2)
            page2.wait_for_selector('[data-noir-state="detected"]', timeout=10_000)
            assert "Detected v2.3.0" in page2.locator(".noir-card").inner_text()
            page2.get_by_role("button", name="Connect NoirWallet").click()
            page2.wait_for_selector('[data-noir-state="connected-testnet"]', timeout=10_000)
            assert "0.42 TAZ" in page2.locator(".noir-card").inner_text()
            if SHOT_DIR:
                page2.screenshot(path=str(SHOT_DIR / "desktop-app-noir-connected.png"), full_page=True)

            page2.get_by_role("button", name="Pay with NoirWallet").click()
            page2.wait_for_function("() => document.querySelector('#work')?.innerText.includes('Test ZEC sent.')", timeout=15_000)
            sent = page2.evaluate("() => window.__noirLastSend")
            assert sent and sent["fundingSource"] == "shielded" and sent["to"].startswith("t2"), f"Bad send payload: {sent}"
            assert page2.locator(f'a[href*="{tx_hex}"]').is_visible()
            check_page_health(page2, "app-noir-injected-1440", c_err2, p_err2)
            ctx2.close()
            print("PASS  E2E 2: Injected NoirWallet v2.3.0 detect -> connect -> shielded payment broadcast")

            # --- TEST 3: Injected NoirWallet Mainnet guard ---
            ctx3 = browser.new_context(viewport={"width": 1440, "height": 900})
            page3 = ctx3.new_page()
            c_err3, p_err3 = [], []
            page3.on("console", lambda m: c_err3.append(m.text) if m.type == "error" else None)
            page3.on("pageerror", lambda e: p_err3.append(str(e)))
            page3.add_init_script(
                f"({NOIR_INIT_SCRIPT})({json.dumps({'version': '2.3.0', 'transparent': 't1MainnetAddr', 'shielded': 'u1mainnetshieldedaddr0001', 'balance': '1.00', 'txid': tx_hex})});"
            )
            mock_relay(page3)
            open_zec_pay_step(page3)
            page3.get_by_role("button", name="Connect NoirWallet").click()
            page3.wait_for_selector('[data-noir-state="connected-mainnet"]', timeout=10_000)
            assert page3.get_by_role("button", name="Pay with NoirWallet").is_disabled()
            check_page_health(page3, "app-noir-mainnet-guard", c_err3, p_err3)
            ctx3.close()
            print("PASS  E2E 3: NoirWallet Mainnet safety guard disables send button")

            # --- TEST 4: Live /proof 12/12 checks + interactive ZcashHeaderChain & ZecProofDesk SPV ---
            ctx4 = browser.new_context(viewport={"width": 1440, "height": 900})
            page4 = ctx4.new_page()
            c_err4, p_err4 = [], []
            page4.on("console", lambda m: c_err4.append(m.text) if m.type == "error" else None)
            page4.on("pageerror", lambda e: p_err4.append(str(e)))
            page4.goto(f"{BASE}/proof", wait_until="networkidle")
            page4.wait_for_function("() => document.querySelector('#proof')?.innerText.includes('12 of 12 hold up')", timeout=60_000)
            page4.wait_for_function("() => document.querySelector('#spv-explorer')?.innerText.includes('4,784,089')", timeout=25_000)
            # Test interactive header inspector pill
            page4.get_by_role("button", name="Chain tip 4784089").click()
            page4.wait_for_function("() => document.querySelector('#spv-height')?.value === '4784089'", timeout=15_000)
            # Test live on-chain ZecProofDesk.checkPayment() + Equihash/fromShieldedPool breakdown tabs
            page4.get_by_role("button", name="Verify Equihash + shielded payment live").click()
            page4.locator('[data-spv-verified="true"]').wait_for(state="visible", timeout=30_000)
            verified_text = page4.locator('[data-spv-verified="true"]').inner_text()
            assert "Passed (1487-byte header)" in verified_text and "Sapling / Orchard shielded pool" in verified_text, verified_text
            page4.locator('#spv-explorer [role="tab"]', has_text="fromShieldedPool(NO_INPUTS)").click()
            assert "0xA04B...3BA" in page4.locator("#spv-explorer .spv-breakdown-body").inner_text()
            page4.locator('#spv-explorer [role="tab"]', has_text="Header Sync & Relayer API").click()
            assert "/api/spv-sync" in page4.locator("#spv-explorer .spv-breakdown-body").inner_text()
            if SHOT_DIR:
                page4.screenshot(path=str(SHOT_DIR / "desktop-proof-spv.png"), full_page=True)
            check_page_health(page4, "proof-1440", c_err4, p_err4)
            ctx4.close()
            print("PASS  E2E 4: /proof 12/12 live checks + interactive ZcashHeaderChain & ZecProofDesk SPV")

            # --- TEST 5: Multi-viewport Visual Audit (/, /app, /proof, /docs) on 1440x900, 390x844, 375x812 ---
            for vw, vh, tag in [(1440, 900, "desktop"), (390, 844, "mobile390"), (375, 812, "mobile375")]:
                ctx = browser.new_context(viewport={"width": vw, "height": vh})
                page = ctx.new_page()
                c_err, p_err = [], []
                page.on("console", lambda m: c_err.append(m.text) if m.type == "error" else None)
                page.on("pageerror", lambda e: p_err.append(str(e)))
                mock_relay(page)

                for route, name in [("/", "home"), ("/app", "app"), ("/proof", "proof"), ("/docs", "docs")]:
                    page.goto(f"{BASE}{route}", wait_until="networkidle")
                    page.wait_for_timeout(1100 if route == "/" else 600)
                    if route == "/":
                        # Verify 10-Second Judge Guide is present and no concatenated EN/ID text in DOM (e.g. "Open the appBuka aplikasi")
                        assert "10-Second Judge Guide" in page.locator("#judge-guide").inner_text()
                        if tag == "desktop":
                            page.locator("#hero-live-demo").click()
                            page.locator('[data-live-demo-state="done"]').wait_for(state="visible", timeout=45_000)
                            demo_text = page.locator("#live-demo").inner_text()
                            assert "1-in-32" in demo_text and "Valid proof" in demo_text, f"Unexpected 1-click demo text: {demo_text}"
                        en_expected = ["Open the app", "Try Zero-Wallet Tour", "Try Zero-Wallet Tour", "Try a round", "Open the app", "Open the app"]
                        id_expected = ["Buka aplikasi", "Coba Tur Tanpa Dompet", "Coba Tur Tanpa Dompet", "Coba satu putaran", "Buka aplikasi", "Buka aplikasi"]
                        app_texts = page.eval_on_selector_all('a[href="/app"]', "els => els.map(e => e.textContent.trim())")
                        assert app_texts == en_expected, f"Bad EN app button texts: {app_texts}"
                        page.locator("button[data-lang]").click()
                        id_texts = page.eval_on_selector_all('a[href="/app"]', "els => els.map(e => e.textContent.trim())")
                        assert id_texts == id_expected, f"Bad ID app button texts: {id_texts}"
                        page.locator("button[data-lang]").click()
                    if route == "/app":
                        page.get_by_role("button", name="Make my tickets").click()
                        page.get_by_role("button", name="Skip, it’s test money").click()
                        page.get_by_role("radio", name="Test ZEC").click()
                        page.locator("[data-zcash-uri]").wait_for(state="visible", timeout=25_000)
                        page.wait_for_timeout(400)
                    if SHOT_DIR:
                        page.screenshot(path=str(SHOT_DIR / f"{tag}-{name}.png"), full_page=(route != "/"))
                        if route == "/":
                            page.locator("#judge-guide").scroll_into_view_if_needed()
                            page.wait_for_timeout(200)
                            page.screenshot(path=str(SHOT_DIR / f"{tag}-judge-guide.png"))
                    check_page_health(page, f"{tag}-{name}", c_err, p_err)
                ctx.close()
            print("PASS  E2E 5: Multi-viewport visual & overflow audit (1440x900, 390x844, 375x812 across /, /app, /proof, /docs)")

            browser.close()
    finally:
        server.terminate()
        try:
            server.wait(timeout=5)
        except Exception:
            server.kill()


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"FAIL  {exc}", file=sys.stderr)
        sys.exit(1)
