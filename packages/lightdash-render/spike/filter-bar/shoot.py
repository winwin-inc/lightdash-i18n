#!/usr/bin/env python3
"""spike 裸页挂载验证（与 shoot.mjs 同一组断言，改用 hub venv 的 Python Playwright）。

为什么另写一份：仓库里的 node 版 playwright 是 1.44.1（配套 chromium r1112），而本机装的是
chromium-1255（配套 1.65.x），版本不配会让 launch / goto 一直挂着（worker 的几次尝试都卡在这里）。
hub 的 e2e 用的就是 Python Playwright 1.65 + chromium-1255，这里保持同一套。

    /home/yzqzy/projects/lightdash-hub/.venv/bin/python shoot.py

流程：起 127.0.0.1 静态服务 → 打开 index.html → 等挂载 → 全页截图 →
      类目控件输入「奶」→ 等候选下拉 → 点第一个候选 → 断言已选 tag 与 onApply →
      打开月份选择器并截图 → 数字输入框可输入 → 检查 console error / pageerror。
截图落在 shots/ 下。
"""

from __future__ import annotations

import json
import sys
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parent
SHOTS = HERE / "shots"
results: list[tuple[str, bool, str]] = []


def record(name: str, ok: bool, detail: str = "") -> None:
    results.append((name, ok, detail))
    print(f"{'PASS' if ok else 'FAIL'}  {name}{f' — {detail}' if detail else ''}")


def serve() -> ThreadingHTTPServer:
    handler = partial(SimpleHTTPRequestHandler, directory=str(HERE))
    handler.log_message = lambda *_args: None  # type: ignore[attr-defined]
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True).start()
    return server


def main() -> int:
    SHOTS.mkdir(exist_ok=True)
    server = serve()
    port = server.server_address[1]
    console_errors: list[str] = []
    console_warnings: list[str] = []
    page_errors: list[str] = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": 1280, "height": 800})
        page.set_default_timeout(15000)
        page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)
        page.on("console", lambda msg: console_warnings.append(msg.text) if msg.type == "warning" else None)
        page.on("pageerror", lambda err: page_errors.append(str(err)))
        page.goto(f"http://127.0.0.1:{port}/index.html", wait_until="load")

        # MultiSelect 自带 <input type="hidden">，一律只认可见输入框
        page.wait_for_selector(".ldb-filter-control input:visible")
        count = page.locator(".ldb-filter-control").count()
        record("挂载：3 个筛选控件渲染", count == 3, f"渲染了 {count} 个 .ldb-filter-control")
        rows = [page.locator(".ldb-filter-row").nth(i) for i in range(3)]
        # 月份选择器是 <button>（MonthPickerInput），类目是可搜索 input，数字是 <input type=number>
        inputs = [
            row.locator("input:visible, button.mantine-MonthPickerInput-input").first
            for row in rows
        ]
        record("每个控件 1 个可见输入框", all(i.count() == 1 for i in inputs), f"可见输入框 {[i.count() for i in inputs]} 个")
        placeholder = inputs[0].get_attribute("placeholder")
        record("i18n：占位符是中文", bool(placeholder) and any("\u4e00" <= ch <= "\u9fa5" for ch in placeholder), f"placeholder={placeholder}")
        page.screenshot(path=str(SHOTS / "01-initial.png"), full_page=True)

        category = inputs[0]
        category.click()
        category.press_sequentially("奶", delay=40)
        # Mantine MultiSelect 还渲染一份隐藏的原生 <select multiple>（<option> 也带 role=option、且被
        # Playwright 判为可见），按 role 定位点到的是被盖住的那份；只认自定义下拉项
        # 候选要等防抖 + searchCandidates 返回（约 0.5 s）；「添加 "奶"」这一项一开始就在，不能当候选
        page.locator(".mantine-MultiSelect-item:visible", has_text="奶茶").first.wait_for()
        options = page.locator(".mantine-MultiSelect-item:visible").all_text_contents()
        record("搜索「奶」出现候选下拉", len(options) > 0, f"候选 {len(options)} 个：{' / '.join(o.strip() for o in options[:5])}")
        page.screenshot(path=str(SHOTS / "02-category-dropdown.png"), full_page=True)

        page.locator(".mantine-MultiSelect-item:visible", has_text="奶茶").first.click()
        page.wait_for_timeout(300)
        # 已选 tag 在 MultiSelect 的 values 区里（innerText 不含），用 text_content
        text = rows[0].locator(".ldb-filter-control").text_content() or ""
        record("选中候选后出现已选 tag", "奶茶" in text, f"已选：{text.strip()[:40]}…")
        applied = page.evaluate("window.__spike.applied")
        record(
            "onApply 收到选中值",
            bool(applied) and "奶茶" in json.dumps(applied[-1], ensure_ascii=False),
            f"applied={json.dumps(applied, ensure_ascii=False)}",
        )
        page.screenshot(path=str(SHOTS / "03-category-selected.png"), full_page=True)

        # 点空白处让类目下拉收起（它会盖住下面的行），再操作月份选择器
        page.mouse.click(1000, 650)
        page.wait_for_timeout(300)
        record(
            "点空白处后类目下拉收起",
            page.locator(".mantine-MultiSelect-item:visible").count() == 0,
        )
        month = inputs[1]
        month.click()
        month_open = False
        # MonthPickerInput 是 <button aria-haspopup=dialog>，弹层是 role=dialog 的
        # .mantine-Popover-dropdown：按真实弹层判定（类名模糊匹配会命中按钮自己，造成假阳性）
        popover = page.locator('.mantine-Popover-dropdown:visible')
        box = None
        try:
            popover.first.wait_for(timeout=8000)
            box = popover.first.bounding_box()
        except Exception:  # noqa: BLE001
            box = None
        month_open = bool(
            box and box["width"] > 100 and box["height"] > 100 and month.get_attribute("aria-expanded") == "true"
        )
        page.wait_for_timeout(300)  # 等弹层过渡结束再截图
        labels = [x for x in page.locator(".mantine-Popover-dropdown:visible button").all_text_contents() if x]
        record("月份选择器下拉可打开", month_open, f"弹层 {box}；按钮：{' / '.join(labels[:5])}")
        page.screenshot(path=str(SHOTS / "04-month-picker.png"), full_page=True)
        page.keyboard.press("Escape")
        kept = page.locator(".ldb-filter-row").nth(0).locator(".ldb-filter-control").text_content() or ""
        record("操作别的控件后，类目已选值仍在（受控状态闭环）", "奶茶" in kept)

        number = inputs[2]
        number.fill("12.5")
        page.wait_for_timeout(300)
        record("数字输入框可输入", "12.5" in (number.input_value() or ""), f"value={number.input_value()!r}")

        record("无 pageerror", not page_errors, " | ".join(page_errors))
        record("无 console error", not console_errors, " | ".join(console_errors))
        browser.close()
    server.shutdown()
    server.server_close()
    for warning in console_warnings:
        print(f"  console warning: {warning[:300]}")
    failed = [name for name, ok, _ in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} 通过；截图在 {SHOTS}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
