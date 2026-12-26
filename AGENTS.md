# Cisco PSIRT 協作規則

接手前先讀 [交接紀錄](docs/HANDOFF.md)、[README](README.md) 和本次涉及的測試。向使用者說明進度時使用繁體中文。正式版以 GitHub `main`、成功的 Pages 部署及站上 `version.json` 交叉確認。交接紀錄只代表寫入當時。

## 在共用資料夾接手

1. 在指定的 `Z:\cisco-psirt-dashboard` 核對 `git rev-parse --show-toplevel`、`git status -sb`、`git worktree list`、`git fetch origin`、`git log -1 --oneline origin/main`。Z 槽可能顯示對應的網路共享路徑。Windows 可用本機的 `Start-PSIRT.cmd`。若磁碟無法存取，先回報原因與待辦。
2. 對照進行中的 PR、交接紀錄及尚未提交的檔案。先在 PR 草稿或專屬交接檔寫明負責人、基準提交、範圍及預計修改的檔案。若和另一位協作者重疊，先協調，避免互相覆蓋。
3. 每項任務從最新 `origin/main` 建立獨立分支和工作目錄。多個終端共用同一目錄時，切換分支會同時改到別人的檔案。可在 Z 槽專案的本機排除目錄 `project-history/worktrees/<任務名>` 建立獨立工作樹。先以 `git check-ignore` 確認已排除。網路磁碟若無法建立工作樹，改用獨立副本或 GitHub 分支。
4. 逐一加入本次指定檔案，檢查 `git diff --cached`。保留他人的暫存、未追蹤檔與本機修改。禁止強制推送、重設或清空共用目錄。金鑰、設備清單、測試瀏覽器資料及內部網路位置留在本機。

## 變更與驗收

- 公告計數須依 ID 去重，保留首次發布、最後更新及已觀測修訂的時間規則。查核不完整時要明示。設備證據不足時保留待確認。標題沿用 Cisco 原文，介面沿用 NTT DATA 樣式。
- 設備查核、週報封存、獨立捲動、兩種 PDF 與郵件草稿等既有功能，依影響範圍回歸驗證。介面改動附桌機及手機驗收結果。說明資料來源、時間範圍、異常處理和已知限制。
- 依 [PR 驗證流程](.github/workflows/verify.yml) 在獨立目錄執行語法檢查、Python 與完整 Node 測試。設定 `PSIRT_CHROME` 後確認瀏覽器案例有執行。測試離線建置請用專案測試，直接執行 `node build-pages.mjs` 會改動共用快照。
- 每次更新都要留下可接續的 [交接紀錄](docs/HANDOFF.md)。使用者操作改動同步更新 README、使用手冊及相關測試。功能發版同步更新 `VERSION` 和 `releases/<版本>.md`。純文件異動沿用現有產品版號。

## 合併與上線

- 同步最新 `main`，核對自動更新提交和其他 PR，重新驗證受影響的項目。PR 的變更清單須符合本次範圍。最後一次提交的必要檢查通過且符合審核要求後，才能合併已獲授權上線的變更。
- 按 [部署流程](.github/workflows/deploy.yml) 追查該提交的建置、Pages 部署、公開雜湊與瀏覽器驗收。新版本確認 GitHub Release 標籤及說明；既有版本確認工作流程是否沿用原 Release。區分「已提交」「已合併」「已部署」「正式站已驗收」。
- 在原 PR 補上最終提交、Actions、正式站及 Release 的連結和驗收結果。若失敗，記錄失敗步驟、最後成功版本、復原方式及下一個負責人。同步 Z 槽前再次檢查共用目錄，僅在分支與檔案狀態允許時快轉。
