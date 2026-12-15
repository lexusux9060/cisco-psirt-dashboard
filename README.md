# Cisco PSIRT 安全公告追蹤

[開啟儀表板](https://lexusux9060.github.io/cisco-psirt-dashboard/)

以台灣時間統計首次發布或最後更新在期間內的 Cisco 公告，公告 ID 只計一次。兩者皆符合時，變更歸為首次發布，趨勢採最後更新日。產品可重複計入，IOS XE、IOSXE 統一歸為 IOS-XE。全級別卡片與分布用於切換風險，報告依所選條件統計，關鍵字僅篩明細。

共用資料以台灣時間週一 08:00 為更新目標。GitHub Actions 另於週一 08:35 和 10:35 排程核對公開快照，過期或讀取失敗時補跑。GitHub 排程可能延遲。維護者可從 [Actions](https://github.com/lexusux9060/cisco-psirt-dashboard/actions/workflows/deploy.yml) 手動執行。首頁立即更新與關注產品保存在目前瀏覽器。

## 維護

- 使用 Node.js 24 執行 `node --test`，再以 `node build-pages.mjs` 查詢 Cisco、更新 `data/advisories.json` 並建置至 `dist/pages`。
- [Cisco 公告中心](https://sec.cloudapps.cisco.com/security/center/publicationListing.x) 提供日期與風險級別，CSAF 的 known_affected 提供產品資料。需人工校正時，在 `cisco-listing.mjs` 的 reviewedProducts 依公告 ID 和原始 modified 時間記錄官方受影響清單，修訂後自動重新查核。
- 選擇報告以瀏覽器列印功能儲存 PDF。勾選公告的繁中翻譯使用瀏覽器本機翻譯功能，無法使用時可保留 Cisco 原文。

## 週報判讀

- 週一 00:00 起算，結束時間不含下一週的 00:00。週報預設最近完整週。30／90 日區間以選定週次為基準。「本週至今」截至已查核時間。
- 採 Cisco 最新紀錄。修訂日跨週移動時，舊週筆數可能改變。立即更新會列出原期間因修訂移出的公告，包含未套用產品、等級等條件的項目。無法由最後更新日重建所有歷史版本。
- 風險列與圓環保留全級別供切換。符合總數、趨勢和產品依選定等級顯示。明細搜尋保留 ID 原文，亦可用 IOS XE 或 IOS-XE。搜尋只縮小明細，儀表板 PDF 也會標明搜尋範圍。
- 「全選本頁」只作用於當頁最多 8 則，取消不影響其他頁。跨週選取時可檢視條件外項目，再決定匯出範圍。明細文件與所選修訂不符時顯示未取得及 Cisco 連結。

## 架構與介面

1. `catalog.mjs` 定義產品別名、官方連結、CSAF 欄位及版本核對。公告 ID 不分大小寫，首次發布時間須相同，修訂比到分鐘，兼容 Cisco 清單秒數精度。
2. `cisco-listing.mjs` 檢查分頁連續性、合併快照及驗證快取。單次 Cisco 查詢限時 12 秒。共用資料由 `build-pages.mjs` 建置。本機資料不回寫 GitHub。快取超前裝置時間 5 分鐘以上會略過。
3. `summary.mjs` 統一期間、排序、統計與週一 08:00 到期判定。缺資料的零值顯示「—」。`ui/dashboard.js` 呈現結果，點選匯出時載入 `ui/reports.js` 與 `advisory-report.mjs`。預覽與列印沿用相同資料。
4. 使用既有 NTT DATA 標誌及曲線。深藍 #070F26 為品牌底，亮藍 #19A3FC 為主要動作。依頁面字級及可用寬度在 67、52、43 和 23 em 調整排列。窄螢幕收合次要篩選。觸控主要操作至少 44px。維持鍵盤順序及可見焦點。數字首次遞增 800ms，懸停 200ms，降低動態偏好下直接顯示結果。
5. 公開頁面不儲存金鑰。連線限同源及兩個 Cisco 主機。建置時計算佈景腳本 SHA-256，請修改來源後重建。靜態報告樣式與圖表仍用行內樣式。

## 發佈前驗證

使用 Node.js 24 執行 `node --test`。離線建置測試只會寫入獨立暫存目錄。正式執行 `node build-pages.mjs` 會更新追蹤中的快照，若只想驗證請使用獨立副本。從 HTTP 服務檢查建置目錄，避免直接以檔案網址開啟 ES 模組。

- PR 驗證只讀取程式，檢查 JS 語法及全套測試，並以 Chrome 開啟建置後的頁面。可在本機將 `PSIRT_CHROME` 設為已安裝的 Chrome 執行檔路徑，一併驗證渲染。合併至 main 後會觸發發佈，請先查看驗證結果。
- 對照週次、30／90 日、修訂與首次、IOS-XE、關注、搜尋、頁碼、報告內的筆數。立即更新後模擬斷線，確認保留最後成功資料。
- 以 320、390、768、1440px 與 200% 文字檢查。Tab 順序需符合畫面，方向鍵和 Escape 可操作趨勢。深淺切換、返回原分頁及跨頁勾選不可清空目前工作。
- 驗證兩種 PDF 的連結、頁碼及表格。翻譯缺少語言套件時保留 Cisco 原文。已知限制及後續驗收見 [優化紀錄](OPTIMIZATION_BACKLOG.md)。
