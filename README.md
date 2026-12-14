# Cisco PSIRT 安全公告追蹤

[開啟儀表板](https://lexusux9060.github.io/cisco-psirt-dashboard/)

以台灣時間統計首次發布或最後更新在期間內的 Cisco 公告，公告 ID 只計一次。兩者皆符合時，變更歸為首次發布，趨勢採最後更新日。產品可重複計入，IOS XE、IOSXE 統一歸為 IOS-XE。全級別卡片與分布用於切換風險，報告依所選條件統計，關鍵字僅篩明細。

共用資料以台灣時間週一 08:00 為更新目標。GitHub Actions 另於週一 08:35 和 10:35 排程核對公開快照，過期或讀取失敗時補跑。GitHub 排程可能延遲。維護者可從 [Actions](https://github.com/lexusux9060/cisco-psirt-dashboard/actions/workflows/deploy.yml) 手動執行。首頁立即更新與關注產品保存在目前瀏覽器。

## 維護

- 使用 Node.js 24 執行 `node --test test/weekly.test.mjs`，再以 `node build-pages.mjs` 查詢 Cisco、更新 `data/advisories.json` 並建置至 `dist/pages`。
- [Cisco 公告中心](https://sec.cloudapps.cisco.com/security/center/publicationListing.x) 提供日期與風險級別，CSAF 的 known_affected 提供產品資料。需人工校正時，在 `cisco-listing.mjs` 的 reviewedProducts 依公告 ID 和原始 modified 時間記錄官方受影響清單，修訂後自動重新查核。
- 選擇報告以瀏覽器列印功能儲存 PDF。勾選公告的繁中翻譯使用瀏覽器本機翻譯功能，無法使用時可保留 Cisco 原文。
