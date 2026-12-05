# Ops v1 · 營運模式設計稿

此目錄包含四個新檔案，僅供設計討論：

- `index.html`：五個畫面的獨立互動原型，內置 CSS、vanilla JS 及虛構資料。
- `automation-yaml.md`：自動化欄位表、完整 ebay-cards 示例及驗證規則。
- `sqlite-schema.md`：未執行的 DDL、索引、保留策略及每個畫面的查詢示例。
- `README.md`：開啟方式、截圖參數及待決事項。

沒有 production code、套件、CDN、外部字型、fetch、資料庫或服務連線。主題色值直接複製自 `src/modules/command-center/theme.css` 的 `:root:root` / `:root.dark`，字型 token 在深色下繼承；沒有 import 原始檔。另加錯誤狀態色，配合文字標籤，不只靠顏色傳達狀態。

## 開啟與截圖

直接在瀏覽器開啟本目錄的 `index.html`，不需要啟動 server。Windows 位址格式：

```text
design/ops-v1/index.html?theme=light&screen=ops
```

可將 `theme` 換成 `light` / `dark`，將 `screen` 換成下表任一值。預設為 light / ops。有效 hash 優先於 screen 參數；因此畫面內導覽不會被原有 query 鎖定。新視窗會保留當前主題、移除 screen 參數並設定對應 hash。

| 畫面 | screen | hash |
|---|---|---|
| 營運總覽 | ops | #/ops |
| 審批隊列 | approvals | #/ops/approvals |
| 卡牌數據流 | feeds | #/ops/feeds/ebay-cards |
| 運行紀錄 | run | #/ops/runs/run_0142 |
| 牆模式 | wall | #/wall |

例如 `index.html?theme=dark&screen=feeds` 或 `index.html?theme=light#/ops/approvals`。截圖工具可直接載入 file URL，建議桌面 1440×1000、手機 390×844；全部內容同步產生，不需要按掣或等待網絡。此工作未啟動瀏覽器或 headless process，以上是可供後續驗收的入口。

## 互動與設計範圍

- 總覽的五個狀態 chips 可篩選工作，數字是該狀態的總項數。
- 審批的批准 / 拒絕只顯示「設計稿：未接駁」，不改變狀態。
- 數據流有 15 張明顯虛構卡牌；搜尋、最低折讓、最長剩餘時間及全部欄頭排序可組合使用。正折讓代表低於參考市價，並非價格漲幅；價格統一 HK$。連結只指向 example.com，只有使用者點擊才會開啟外部頁面。
- 運行畫面固定展示 run_0142；其他 `/ops/runs/:id` 也會落入同一示例，並不查找真實 run。相關審批來自同一自動化的較早 run，畫面有明確說明。
- 每個非牆畫面有「⧉ 新視窗」，由直接點擊呼叫 window.open；瀏覽器仍可能受本機彈出視窗設定影響。「對話」為不可操作的 dead link。
- 牆模式**永遠深色，沒有新視窗按鈕**，亦沒有 top bar、導覽、連結、按鈕或 hover 互動。每秒更新 HKT 時鐘，每 5 秒更新完成數、tokens 及「上次更新 HH:MM:SS」；每 20 次循環重設。數值跳動為示例，不代表真實工作。
- 手機版卡片折行；表格在自己的可捲動容器內橫向捲動。互動元素有焦點樣式，排序狀態有 aria-sort，toast 有 live region。
- HTML 的示例運行日期固定為 2030-04-18，牆模式時鐘使用裝置真實時間。普通畫面的剩餘時間及用量不會自動更新；重新載入會回復原始示例。主題切換只保留在本頁記憶體及新視窗 URL，沒有 localStorage。

## 待負責人決定

1. 審批權限採 any 還是 all？是否需要與申請者分離的指定角色，以及更長稽核保留期？
2. 出價是否永遠要審批？金額門檻、運費及稅款如何計算？HKD / USD 是否保持完全獨立？
3. AI 方案百分比按 tokens、費用還是供應商配額計算？正式費用精度是否需要微美元？
4. 排程錯過、失敗重試、同時工作上限及日界線規則是否採用 YAML 提案？
5. 參考市價的資料來源、品質等級及更新頻率如何定義？本稿沒有實際 eBay 整合。
6. 牆模式是否只顯示已明確允許的工作？裝置尺寸、觀看距離及真實刷新頻率是多少？
7. 正式版需要哪些通知渠道、輸出下載格式、歷史搜尋及審批深層連結？本稿只導向整個審批隊列。

所有識別碼及名稱均為虛構示例；沒有讀取憑證檔、修改其他檔案、提交、合併或啟停服務。尚未做實際瀏覽器截圖驗收；此限制遵守本次不啟動任何 server / process 的要求。
