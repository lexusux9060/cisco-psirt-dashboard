# Cisco PSIRT 安全公告追蹤

[開啟儀表板](https://lexusux9060.github.io/cisco-psirt-dashboard/) · [使用手冊](使用手冊.txt)

## 查詢公告

1. 用 **7／14／30／90 天** 快篩，或按 **選擇日期**，在月曆設定起訖再套用。首尾日期都計入，採台灣時間；月曆圓點標示有封存的週次。
2. 依產品、影響等級或公告變更類型篩選。關鍵字可搜尋標題、公告 ID、產品或 CVE，只會縮小明細，不改變期間統計。
3. 公告列的 **查看 Cisco** 可開啟官方原文。「資料涵蓋至」是統計截止；「立即更新」只在目前瀏覽器查核，不改變其他人看到的資料。

## 核對設備

- **設備查核** 可比對單台；**我的設備異動** 可透過 [CSV 範例](https://lexusux9060.github.io/cisco-psirt-dashboard/device-inventory-example.csv) 匯入清單後批次查核。`platform`、`version` 必填，`model` 選填。清單留在目前瀏覽器。
- 查無結果或證據不足不代表不受影響，請以 Cisco 官方公告為準。

## 匯出通報

- **匯出儀表板 PDF** 會開啟目前統計範圍的預覽；若只需通報特定公告，勾選後按 **匯出已選 PDF**。
- 在 Windows 使用 Outlook Classic 的郵件草稿功能，請依[使用手冊](使用手冊.txt)安裝連接程式。草稿不會自動寄送。

## 開啟異常

按 **重新開啟儀表板**；若仍無法載入，確認瀏覽器允許 JavaScript，再用無痕／私密視窗重試。也可直接到 [Cisco 公告中心](https://sec.cloudapps.cisco.com/security/center/publicationListing.x) 查詢。
