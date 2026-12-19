# Intiface Central for SillyTavern

這是一個 SillyTavern 的擴展插件，透過 Buttplug 協議連接到 [Intiface Central](https://intiface.com/)，讓你可以手動或從聊天控制相容的裝置。

[English Version](README.md)

## ⚠️ 安全警告

**本插件會讓 AI 模型控制你身上的裝置。** 連接之前請先讀完這一節。

### 模型可以控制什麼

插件連線期間，聊天室裡的文字都會被當成裝置指令，包含：模型的回覆、你自己的訊息、角色卡、世界書、正則腳本，以及任何被貼上或引用的文字。任何能寫進聊天室的內容，都能驅動你的裝置。支援四種功能：

*   **震動 (Vibrate)** — 1～2 個馬達的 0–100% 強度，以及震動模式腳本。
*   **擺動 (Oscillate)** — 0–100% 強度，以及擺動模式腳本。
*   **旋轉 (Rotate)** — 0–100% 轉速，預設順時針（模式指令可加 `"clockwise": false` 改成逆時針）。
*   **線性伸縮 (Linear)** — 0–100% 位置與單次行程時間／速度，包含速度漸變與多段循環模式。

裝置實際具備哪些功能是由裝置本身決定，不是本插件決定：插件只使用 Intiface Central／Buttplug 回報的能力，裝置沒有的控制項會被隱藏（除非開啟「開發者模式」）。Buttplug 本身支援 750 種以上的硬體（Lovense、Kiiroo、The Handy、We-Vibe、Satisfyer、Vorze、Magic Motion、OSR-2/SR-6 等），完整清單與每台裝置具備的功能請見 [IOSTIndex](https://iostindex.com/)。本插件本身無法掃描、配對或開啟硬體電源，只能對你已在 Intiface Central 連上的裝置送出指令。

### 風險

*   指令會立即執行且沒有確認提示，只要「循環執行指令」保持勾選，就會排隊並重複執行——裝置可能在你沒預期的時間啟動、變強，或比你預期持續更久，包含你不在螢幕前的時候。
*   強度與時間來自文字，不是你本人：提示注入、意料之外的生成結果，或貼上／引用的訊息，都可能產生你沒有要求的數值（最高到設定的上限，預設 100%）。
*   不同裝置對相同強度的實際反應差異很大，請先設定較低的「最大震動值」與「最大擺動值」。
*   本軟體依現狀提供，不附帶任何擔保，使用風險自負。

### 如何立即停止裝置

1.  按控制面板的 **全部停止 (Stop All)**——一鍵把所有已連線裝置歸零、中止正在跑的模式／佇列指令／閱讀動畫，並取消勾選 **循環執行指令**。連線不會斷，所以下一則聊天訊息照常運作。
2.  在單一裝置卡片按 **Stop Vibrate** / **Stop Oscillate** / **Stop Stroking**。這幾顆按鈕會「順便」把播放清單／佇列暫停（這是刻意的，播放到一半想停時才真的全停）——要繼續請按 **Resume**，要重來請按 **Restart**。**Stop Stroking** 只是不再送下一次行程，裝置會停在當下的位置。
3.  按控制面板的 **Disconnect**——會送 *Stop All Devices* 給 Intiface，並清空指令佇列、停止所有排隊中與循環中的指令。
4.  在 Intiface Central 停止引擎（等於結束伺服器連線，所有裝置輸出都會停止），或在它的 Devices 分頁使用滑桿／停止控制項。
5.  直接按裝置上的實體電源鍵，或把它拿下／拔掉電源。

### 建議習慣

*   每次使用都設定 **安全計時器**（N 分鐘後自動斷線）並按 **開始計時**，時間到插件會自動斷線並停止所有動作。
*   在「設置」把 **最大震動值 1 / 2**、**最大擺動值**、**最大旋轉值** 調到 100% 以下，讓任何指令都不會超過你設的上限。
*   離開時取消勾選 **循環執行指令**，切換聊天或角色前先 Disconnect。

## 功能特色

*   **連接到 Intiface Central：** 透過 Intiface 提供的 Buttplug 協議輕鬆連接您的玩具。
*   **手動控制：** 介面中提供簡單的滑桿和輸入框，讓您手動控制連接設備的震動強度、擺動、旋轉、線性位置和移動持續時間。
*   **聊天驅動控制：** 透過 SillyTavern 聊天直接發送指令來自動化體驗。插件會監聽最新訊息中的特定指令來調整設備功能。
*   **順序執行與閱讀節奏：** 當一則訊息中有多個指令時，它們會依序執行。插件會模擬「閱讀速度」，根據指令在文本中的距離來延遲執行後續指令，創造出與閱讀同步的自然流暢感。
*   **視覺高亮：**
    *   **閱讀高亮 (黃色)：** 「卡拉OK式」的高亮效果會掃過文本，顯示模擬的閱讀進度。
    *   **指令高亮 (粉色)：** 當指令被觸發時，會亮起粉紅色以示激活。
    *   *顏色可在設定中自定義。*
*   **自訂播放與循環模式 (Playlist & Loop Modes)：**
    *   **A-B 片段播放：** 可以在訊息旁設定「起點 (Flag)」與「終點 (Checkered Flag)」，只播放指定的對話區間。
    *   **播放清單循環 (預設)：** 播放到底後（或到達設定的終點後），自動回到第一句（或設定的起點）重新循環。
    *   **只循環最後一條：** 僅不斷重複播放最後一則訊息。
*   **智慧介面：** 控制面板會自動隱藏不支援的功能（例如在震動器上隱藏線性控制），除非啟用了「開發者模式」。

## 安裝方式

1.  開啟 SillyTavern。
2.  點擊頂部工具列的 "Extensions" (擴展) 按鈕。
3.  點擊 "Install Extension" (安裝擴展)。
4.  將此網址複製到輸入框中：https://github.com/Enclave0775/Intiface_Central-Sillytavern-plugin
5.  點擊 "Install just for me" 或 "Install for all users"。

## 使用方法

1.  **啟動 Intiface Central：** 啟動 Intiface Central 並開啟伺服器。這會在 `ws://127.0.0.1:12345` 開啟 WebSocket 伺服器，插件會連接到此處。
2.  **開啟 SillyTavern：** 前往您的 SillyTavern 頁面。
3.  **連接插件：**
    *   您會在右上角選單看到一個新的心電圖圖示。點擊它打開控制面板。
    *   點擊 **Connect** 按鈕。狀態應變為 "Connected"。
    *   插件會自動掃描並列出已連接的設備。
4.  **設定：**
    *   **循環執行指令 (Loop Patterns)：** 勾選此項可在訊息播放完畢後重複執行。取消勾選則停止循環。（注意：手動暫停裝置也會自動取消勾選此選項）。
        *   **播放清單循環 (Full Playlist)：** 從觸發的訊息開始播放到底，然後重新開始。
        *   **只循環最後一條 (Last Message Only)：** 僅重複最後一則訊息。
    *   **循環間隔 (Loop Interval)：** 設定循環之間的延遲時間（毫秒）。
    *   **閱讀速度 (Reading Speed)：** 設定閱讀高亮模擬的速度（字/秒）。預設為 20。
    *   **開發者模式 (Developer Mode)：** 勾選此項以顯示所有控制滑桿，無論設備是否支援。
    *   **顏色 (Colors)：** 自定義閱讀和指令的高亮顏色。
5.  **控制您的設備：**
    *   **手動控制：** 拖動滑桿來設定震動、擺動和線性位置。
    *   **聊天控制：** 在聊天中發送包含特定指令的訊息。

## 聊天指令格式

插件支援多種指令，包括 `VIBRATE`、`OSCILLATE`、`ROTATE`、`LINEAR`、`LINEAR_SPEED` 和 `LINEAR_PATTERN`。

### 震動指令 (Vibrate)

要控制震動，您的訊息必須包含 `"VIBRATE"` 鍵。值可以是 0 到 100 之間的數字，或是用於模式震動的物件。

**範例 (單一數值)：**

`"VIBRATE": 80`

**範例 (模式)：**

要建立震動模式，請提供一個包含 `pattern` 陣列和 `interval`（或間隔陣列）的物件。
`"VIBRATE": {"pattern": [20, 40, 20, 40, 30, 100], "interval": [1000, 3000]}`

### 擺動指令 (Oscillate)

要控制擺動，您的訊息必須包含 `"OSCILLATE"` 鍵。

**範例 (單一數值)：**

`"OSCILLATE": 80`

**範例 (模式)：**

`"OSCILLATE": {"pattern": [20, 40, 20, 40, 30, 100], "interval": [2000, 3000]}`

### 旋轉指令 (Rotate)

要控制旋轉，您的訊息必須包含 `"ROTATE"` 鍵。值可以是 0 到 100 之間的數字，或是用於模式旋轉的物件。預設為順時針，物件中可加 `"clockwise": false` 改成逆時針。

**範例 (單一數值)：**

`"ROTATE": 80`

**範例 (模式)：**

`"ROTATE": {"pattern": [20, 40, 20, 40, 30, 100], "interval": [2000, 3000], "loop": 3, "clockwise": false}`

### 線性指令 (Linear)

控制線性移動。

**範例：**

在 2 秒 (2000ms) 內將設備從 10% 移動到 90% 位置：
`"LINEAR": {"start_position": 10, "end_position": 90, "duration": 2000}`

### 線性速度漸變指令 (Linear Speed Gradient)

建立平滑的速度變化（速度爬升）。

**範例：**

在 10% 和 90% 之間移動，並在 10 個步驟內將速度從 2 秒一次行程逐漸增加到 0.5 秒一次行程：
`"LINEAR_SPEED": {"start_position": 10, "end_position": 90, "start_duration": 2000, "end_duration": 500, "steps": 10}`

### 進階線性模式指令 (Advanced Linear Pattern)

建立具有可變位置、速度和循環的複雜線性移動模式。

```json
"LINEAR_PATTERN": {
  "repeat": true,
  "segments": [
    { "start": 10, "end": 90, "durations": [1000, 500], "loop": 3 },
    { "start": 20, "end": 80, "durations": [1200], "loop": 5 }
  ]
}
```

## 授權

本插件以 **GNU Affero General Public License v3.0 或更新版本**（AGPL-3.0-or-later）授權，完整條文見 [LICENSE](LICENSE)。

### 第三方程式碼

`lib/buttplug.js` 是 [Buttplug JS](https://github.com/buttplugio/buttplug-js) 客戶端函式庫未經修改的壓縮網頁版：

*   函式庫：Buttplug JS（npm 套件 `buttplug`）**v3.2.2**，檔案為 `dist/web/buttplug.js`
*   來源：https://github.com/buttplugio/buttplug-js · https://www.npmjs.com/package/buttplug
*   授權：BSD 3-Clause，© Nonpolynomial Labs LLC。原始聲明保留在檔案中，包含其打包之相依套件的授權標頭。

