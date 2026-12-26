# Cisco PSIRT 開發交接

從 [協作規則](../AGENTS.md) 開始。請先看 [進行中的 PR](https://github.com/lexusux9060/cisco-psirt-dashboard/pulls)，再核對工作分支和目前部署。排程會自行提交公告資料，因此 Git 提交、產品版號與資料快照各自記錄。

## 從哪裡接手

| 要確認的事項 | 檔案與驗證方式 |
| --- | --- |
| 目前正式版 | 讀取 `VERSION`、[版本說明](../releases/)、[正式站版本清單](https://lexusux9060.github.io/cisco-psirt-dashboard/version.json) 及 [Actions](https://github.com/lexusux9060/cisco-psirt-dashboard/actions/workflows/deploy.yml)。核對部署來源提交、`version`、`edition` 及 `assetHashes`。 |
| 公告及週報 | `cisco-listing.mjs`、`build-pages.mjs`、`archives.mjs`、`data/advisories.json`、`data/archives/`。按台灣時間核對涵蓋日期、公告 ID 和變更類型。 |
| 自動更新 | `health.mjs`、`data/check-health.json`、`data/update-health.json`。無變更時查核紀錄可能比站上快照新，依 Actions 執行結果判定。 |
| 設備與報表 | `devices.mjs`、`data/device-index/`、`dashboard-pdf.mjs`、`advisory-report.mjs`、`outlook-bridge.pyw`。設備證據、PDF 文字與連結、郵件草稿附件分開驗收。 |
| 儀表板 | `ui/`、`test/dashboard-ui.test.mjs`、`smoke-pages.mjs`。日期、搜尋、勾選、分頁、報表範圍和行動版需互相一致。 |

## 本次交接 · 2026-12-26（台灣時間）

- **接手基準**　GitHub `main` 及本機 `92c13f0`，產品 v1.9.0。正式站當時的 `edition` 為 `b3be9dd1f9921fe4af02e45facc3de67ca54c1ab776f0cce038752c240ce1404`。日後請重新查詢。
- **工作範圍**　建立多位 AI 可共用的交接規則、PR 查核欄位與 README 入口，忽略 macOS 的 `.DS_Store`。本次沿用 v1.9.0 版號。
- **驗收證據**　Windows 共用磁碟，本次於 Node.js 26.15.1、Python 3.15.2 執行，44 個 JavaScript 語法檢查、94 項 Node 測試與 3 項 Python 測試通過。Chrome 實測含月曆、設備、PDF 及離線建置。已比對本機 Windows 測試副本僅調整測試資源路徑。GitHub CI 直接執行儲存庫原始測試。
- **後續**　到[本次變更的 PR](https://github.com/lexusux9060/cisco-psirt-dashboard/pulls?q=is%3Apr+head%3Adocs%2Fpsirt-agent-handoff-20261226) 查閱最終驗收。若新增或修訂瀏覽器測試，重新核對 Windows 轉換副本。共用磁碟寫入 Git 分支紀錄曾出現 `Bad file descriptor`，建立分支前檢查結果並保留其他工作目錄。

## 每次更新要留下的資訊

開始時開草稿 PR，或在 `docs/handoffs/<日期>-<任務>.md` 建立獨立紀錄。多項工作並行時，每項工作各用一份紀錄。提交前將以下內容更新至 PR 或該次交接檔，附可重現的證據。

1. **工作與負責人**　日期、時區、目標、驗收條件、分支、基準 SHA、負責人與狀態。
2. **影響範圍**　修改檔案、原因、使用者可見差異、資料與舊版相容性、同時進行的其他工作。
3. **測試**　執行環境、指令、通過／失敗／跳過數、人工操作步驟與觀察結果。列明模擬資料及未驗證情境。
4. **交接**　已完成事項、限制、阻塞原因、下一步和負責人。涉及資料時附日期、涵蓋範圍、來源與快照識別碼。
5. **上線**　合併後在同一 PR 留言補登合併 SHA、工作流程、公開網址、正式站驗收、Release 或沿用版本的原因。若需回復，說明要回復的提交、資料相容性及重新驗證步驟。

## 如何重驗

使用 Node.js 24、Python 3 和 Chrome。只在獨立工作目錄執行 `npm ci`，它會重新建立當前目錄的套件。下列為 GitHub Actions 的 Linux 驗證方式。

~~~sh
set -e
npm ci --ignore-scripts --no-audit --no-fund
for file in *.mjs ui/*.js ui/*.mjs test/*.mjs; do
  node --check "$file"
done
python3 test/test_outlook_bridge.py
PSIRT_CHROME=google-chrome node --test
~~~

在 Z 槽的 Windows 環境，依本機 `PROJECT-NOTES.md` 的重驗步驟操作。若使用本機的 `project-history/dashboard-ui.windows.mjs`，請先比對原始測試，確認只有檔案路徑轉換不同，並在結果列出實際採用的測試副本。全新複製的儲存庫可直接使用上述 Linux 流程。

若需要撤回某次功能，先核對正式環境最後成功的提交和資料版本，另開還原 PR，只撤回對應變更。確認最新的共用資料及封存能被舊程式讀取，再走同一套驗證和部署流程。
