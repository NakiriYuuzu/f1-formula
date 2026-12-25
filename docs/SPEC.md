# FORMULA NOVA 25（新星方程式 25）— 實作規格

> F1 風格的非商業同人瀏覽器賽車遊戲。功能架構對標商業作品 F1 25 的「玩法類型」；劇情、模型、音效與音樂皆原創，
> 賽道包含 5 條原創賽道與 40 條依真實佈局重現的賽道（2023 年賽曆的 22 站全部包含在內）。
> 賽季取自電影《F1》（2026-12 使用者決定）：2023 年的 10 支真實車隊與車手加上電影車隊 APXGP，另保留原創虛構名單。只有一套規則與一種賽車規格。
> 本文件 + `src/core/types.ts` + 各模組 stub 檔即為跨模組契約。

## 0. 原創性與智慧財產規則（所有代理必須遵守）

- **真實車隊、車手與 APXGP**（2026-10-29、2026-12 使用者決定：本作非商業、純娛樂，使用者承擔商標風險）：預設名單 `src/data/filmGrid.ts` 收錄
  2023 年賽季的真實車隊名稱、車手姓名、車號與國籍（事實資訊），以及電影《F1》的車隊 APXGP 與其車手姓名、車號。塗裝只以色塊近似
  （`src/data/liveries2023.ts`），車身概念依公開技術報導近似（`render/car/designs.ts` 的 `REAL_TEAM_DESIGNS`）。
  APXGP **只取名稱與配色**：不放車隊標誌、贊助商標誌、簽名，也不放演員的肖像或照片，不引用電影台詞、畫面與音樂。
  仍然**禁止**：F1 / FIA / Formula 1 / Grand Prix 與各車隊的官方標誌圖樣、贊助商品牌與標誌、車手與演員的肖像／照片、
  EA / Codemasters 名稱、F1 25 的 UI 版面、音效、音樂、劇情（Braking Point、Konnersport 等名稱亦禁止）。
  製作名單須保留「與 Formula 1、FIA、車隊、車手無關聯、未獲授權」的聲明。
- **有版權的音樂**（官方主題曲、任何商業歌曲）**不得**放進 repo、`src/` 或公開部署的 `dist/`，也不得由程式從網路下載；
  非商業並不構成使用授權。遊戲內建的背景音樂只用原創曲。
- **真實賽道**（`TrackDef.real` 有值）：依真實佈局重現（中心線取自 OpenStreetMap、高程取自公開 DEM，皆為事實性地理資料），
  以地名命名（例：摩納哥市街賽道、鈴鹿賽道），**不得**使用賽道或賽事的官方標誌、贊助商名稱或品牌地標名稱
  （地標一律泛稱，例如「巨型 LED 球體」「飯店橋」）；介面文字不使用真實人物姓名（以人名命名的彎道名稱只可出現在程式註解）。
  資料來源標註（`real.source`，例如「© OpenStreetMap contributors（ODbL）」）必須保留並顯示在製作名單。
- **原創賽道**（5 條）維持原創虛構，不可「微調後」重現任何真實賽道。
- 所有 3D 模型、貼圖、音效皆以程式生成（three.js geometry、canvas 貼圖、WebAudio 合成）。**執行期不得下載任何外部資產**，
  不得從網路載入字型 / CDN；真實賽道的幾何以 `tools/import-circuit.ts` 離線匯入成 `src/data/tracks/real/*.ts` 原始碼。
  唯一例外（2026-10-29 使用者決定）：玩家在「設定 → 音效」選擇 YouTube 音樂來源並加入連結後，才從 youtube.com 載入 IFrame Player API
  並以 youtube-nocookie.com 播放器播放（`src/audio/youtube.ts`）；可加入多條連結（最多 50 條），依序輪播、整份清單循環。
  播放器不顯示（2026-10-30 使用者決定，與 YouTube API 政策「播放器必須可見、≥ 200×200 px」不符，由玩家自行承擔）：iframe 以 200×200 px
  留在頁面中但完全透明、inert、不接收指標；音樂靜音的場景與背景分頁時仍會暫停。
  內建名單：預設為 `src/data/filmGrid.ts`（電影《F1》的賽季），原創虛構名單為 `src/data/teams.ts`（「新星之路」固定使用，也可在設定選用）。
  背景音樂為原創曲，以 WebAudio 即時合成，每個場景兩到四首輪流播（曲目表是 `src/audio/musicThemes.ts` 的 `SCENE_SCORES`，
  樂譜格式在 `src/audio/musicScore.ts`）。
- **玩家自備內容**（2026-10-07 使用者決定，個人使用）：玩家可在「設定 → 名單」匯入本機名單檔（`src/meta/rosterPack.ts` 驗證，
  存在瀏覽器 localStorage），在「設定 → 音效」選擇本機音樂檔（存在 IndexedDB）或加入 YouTube 連結（存在設定）。這些是玩家自己的內容，
  **不屬於遊戲內容**，不得打包進 `src/` 或公開的 `dist/`。劇情「新星之路」固定使用原創名單。
  玩家自己的檔案可放在 `public/` 下兩個已列入 `.gitignore` 的資料夾，從同源讀取：
  `public/rosters/default.json` 是**本機名單**（開機時由 `src/app/localRoster.ts` 讀取，列在「設定 → 名單」；
  不會自動取代賽季名單，玩家選了「改用本機名單」才生效，選擇會記住），`public/music/` + `bundled.json` 是**本機播放清單**（`src/audio/bundledMusic.ts`；
  單曲 `{ title, file }` 或 `{ tracks: [{ title, file, scenes? }] }`，`scenes` 為 `menu`／`race`／`results`；`musicSource` 預設 `bundled`，
  沒有檔案時安靜地改播原創曲）。`bun run build` 會把它們複製進 `dist/`，含有版權音樂的 `dist/` 不得公開散佈（CI 部署不含這兩個資料夾）。
- 賽車外形依 FIA 技術規則的公開尺寸重現通用的現代 F1 賽車（不仿製任何車隊的特定車款）。
- 通用賽車術語與規則（DRS、ERS、輪胎配方顏色慣例、積分表 25-18-15…、計時紫/綠/黃色慣例）屬一般知識，可以使用。
- 遊戲名稱：`FORMULA NOVA 25` / `新星方程式 25`（`core/defaults.ts` 的 GAME_TITLE）。

## 1. 技術棧與指令

- Vite 8 + TypeScript 7（`strict`）+ three.js r186（WebGLRenderer）。**禁止新增任何依賴**（不可 `bun add`、不可改 package.json）。
- 指令：`bun run typecheck`（= `tsc --noEmit -p tsconfig.json`，只檢查 `src/`）、`bun test`（測試放 `tests/`）、`bun run build`。
- 純邏輯模組（`core`、`track`、`physics`、`race`、`ai`、`data`、`meta` 的非 DOM 部分）**不得 import three.js 或使用 DOM**，
  以便 `bun test` 無頭執行。
- **禁止**：任何 git 指令、任何瀏覽器自動化 / E2E 工具（Playwright、agent-browser、chrome-devtools 等）、啟動長駐 dev server。
  驗證只用 typecheck、bun test、build，以及無頭模擬。
- three r186 API 請以 `node_modules/three/src` 與 `node_modules/@types/three` 為準，避免已棄用 API（會在 console 出警告）。
  addons 由 `three/addons/...` 匯入。

## 2. 世界慣例（摘要，完整見 `src/core/types.ts`、`src/core/math.ts`）

- Y 軸向上，公尺。模擬在 XZ 平面；`y` 只做視覺高度。
- `yaw`：forward = (sin yaw, cos yaw)、right = (−cos yaw, sin yaw)。**向右轉 ⇒ yaw 遞減（yawRate < 0）**。
- 車模建模朝 +Z，`mesh.rotation.y = yaw` 即與模擬一致；模型本地空間 **−X 是車的右側**。
- 橫向偏移、曲率、轉向一律「+ = 右」。
- WorldState 必須是純資料（可 `structuredClone`）。固定步長 `SIM_DT = 1/120`。
- 各模組的私有狀態放在自己擁有的型別：`physics/types.ts`（CarSpec、PhysicsInternal）、`ai/types.ts`（AIState）、
  `race/types.ts`（CarRaceInternal、WorldRaceInternal）——擁有者可自由擴充欄位。`core/*` 與 `data/teams.ts` 原則上不可修改；經專案擁有者同意（2026-10），`core/*` 允許**只做增加**的修改（新增欄位、擴大列舉／範圍），不得刪除或改變既有欄位的意義（例：`Assists.pitAssist`；`Livery.ident`（選填的介面辨識色，見 FEATURES.md 塗裝）；`CarRenderState.damage` 新增選填 `floor` / `suspension`（0..1，渲染車損用）與 `corner`（損傷顯示的那一角，來自 `CarPhysicsState.damageCorner`）；線上多人把 `playerIndex` 由 0 | 1 擴大為 `PlayerIndex` = 0 | 1 | 2 | 3，本機分割畫面仍只用 0 / 1）。

## 3. F1 25 功能對照（本作要實作的範圍）

| F1 25 功能 | 本作對應 | 負責 |
|---|---|---|
| 2025 賽季賽車、10 隊 20 車手 | 電影《F1》的賽季：2023 年 10 隊加 APXGP，11 隊 22 位車手 + 6 位候補（data/filmGrid.ts）；錦標賽為電影的九站（data/filmSeason.ts），駕駛 APXGP 時九站須贏一場，否則車隊遭出售，賽季事件（升級套件、戰鬥底板、車隊處分、換人、天氣）見 3.1；原創名單 10 支虛構車隊、20 位車手 + 6 位候補（data/teams.ts） | 已提供 |
| 新物理與操控 | 四輪各自的荷重與複合滑移輪胎（荷重敏感）、空力下壓、每條賽道的翼面 | physics |
| 賽道（含 LiDAR 掃描重建） | 5 條原創賽道，程式化建模（高度起伏、路緣石、碎石區、護欄、看台、維修區） | track / render |
| 反向賽道 | 每條賽道皆可反向（共 10 種佈局） | track |
| Grand Prix（自訂單場） | 大獎賽：自選賽道/車隊/圈數/天氣/AI 難度/規則/賽制（練習→排位→正賽） | menus / race |
| Time Trial | 計時賽：個人最佳 + 幽靈車 + 本機排行 | race / menus / render |
| Driver Career | 車手生涯：自創車手、加入車隊（含 APXGP）、2023 年賽曆 22 站（另有隨機 12 站、原創 10 站）、積分榜、評價成長、隊友對比、車輛研發（每站賺研發點數，指定自家車隊的零件研發）、AI 車隊整季研發 | menus(meta) |
| My Team（車隊經營） | 我的車隊：自建第 12 隊（場上 24 車；原創名單下為第 11 隊、22 車）、塗裝、零件級研發（10 個零件 × 5 級研發專案，花資金、需數站完成、有成功率）、對手車隊整季研發、資金、簽第二車手 | menus(meta) |
| Braking Point 劇情 | 原創劇情模式「新星之路」6 章 + 挑戰賽（目標制） | menus(meta) |
| F1 World 挑戰 | 挑戰賽清單（同目標系統） | menus(meta) |
| 分割畫面多人 | 本機雙人分割畫面（可加最多 20 台 AI，預設名單 22 車全數上場） | app / render / hud / input |
| 線上 / LAN / 跨平台 | 線上多人：房間碼 + WebRTC，最多 4 位玩家（`docs/plans/phase3-online.md`）；跨平台帳號**不實作** | net / menus |
| 塗裝自訂（號碼、圖樣） | 塗裝編輯器：三色 + 13 種圖樣（含 8 種下半車身外露碳纖維的版面）+ 車號 | menus / render |
| 頒獎台與過場 | 3D 頒獎台場景、開賽燈號 | render / menus |
| 天氣與動態天氣 | 晴/陰/小雨/大雨、動態變化、賽道積水與乾燥、雨滴與水霧 | race / render |
| 輪胎（軟/中/硬/半雨/全雨） | 配方抓地、磨耗、溫度窗口、溼地交叉點；每種配方的套數有限，換下的胎留在車庫，再裝就是舊胎（`src/race/tyreSets.ts`） | physics / race |
| ERS / DRS | ERS 四種模式 + 電池；DRS 偵測點 1 秒規則、起跑或重新起跑 2 圈後開放、雨天停用 | physics / race |
| 進站 | MFD 指定換胎；真實 F1 規則：引道不限速、限速線之間 80 km/h，玩家手動開維修道並按限速器（超速正賽 +5 秒），只有停進維修格自動；「進站自動駕駛」輔助與 AI 走完整自動駕駛；順利的停站約 2.4 秒，偶爾輪槍卡住（約 7 秒）或千斤頂失靈（約 9 秒）；修好所有受損部位（彎掉的懸吊只能拉回到 25% 的輕微彎曲、無法完全修好，依修復量多停最多 10 秒；懸吊撞斷的車開不進維修站；AI 懸吊彎過 50% 會進站修）| race / hud |
| 罰則 | 賽道界線、維修道超速、違規超車、無視藍旗與虛擬安全車差值各罰 5 秒，造成碰撞不罰；全部列在 3.1 | race |
| 賽事管制 | 區段黃旗、虛擬安全車、安全車、紅旗（回維修道、十分鐘、暖胎圈後重新起跑）、賽會審查、泡棉標誌；見 3.1 | race / hud |
| 排位 | 三階段排位（22 車 → 16 → 10；Q3 固定 10 車，前兩節淘汰一樣多）／單圈排位（One-shot）／短排位（3 圈）；AI 成績模擬；決定發車順序 | race / menus |
| 積分 | 正賽 25-18-15-12-10-8-6-4-2-1，最快圈的車手若以前 10 名完賽再加 1 分（2023 年規則）；衝刺賽 8-7-6-5-4-3-2-1，沒有最快圈加分 | race |
| 練習賽 | 計時練習 | race |
| 輔助系統 | 轉向/煞車/ABS/TC/自排/行車線/ERS/DRS 輔助 + 三種預設 | physics / render |
| 賽車設定 | 前後翼、差速器、煞車平衡、懸吊、車高、胎壓 | menus / physics |
| 回溯（Flashback） | 倒帶 5 秒（可設定次數） | app |
| 重播 | 賽後重播：電視轉播鏡頭、播放/暫停/拖曳/倍速 | app / render / hud |
| 鏡頭 | 追焦、遠追焦、T-cam、座艙（含 Halo、方向盤）、鼻錐、電視轉播 | render |
| 車隊無線電 | 原創工程師訊息（中文） | race / hud |
| 控制器 / 震動 | 鍵盤 + Gamepad（標準映射）+ 觸控（手機與平板：螢幕按鈕，拖曳／體感／按鈕三種轉向，見 6.9）+ 震動 | input / hud / app |
| 成就 | 本機成就 12 項 | menus(meta) |
| VR / HDR / Workshop / 雲端存檔 / 反作弊 | **不實作** — 文件說明 | — |

### 3.1 規則一覽

每條規則的數值、出處與說明都在 `src/data/rulebook.ts` 的 `RULEBOOK`，程式讀的是同一份。遊戲裡在「主選單 → 個人 → 比賽規則」與暫停選單的「比賽規則」列出。
出處：「電影」是電影《F1》裡出現的規則，「2023 規則」是 2023 年的 FIA 運動規則，「本作」是遊戲自己的決定或簡化。改規則時兩邊一起改，`tests/rulebook.test.ts` 會比對。

| 類別 | 規則 | 出處 | 內容 |
|---|---|---|---|
| 積分與距離 | 正賽積分 | 2023 規則 | 前 10 名得 25-18-15-12-10-8-6-4-2-1 分。電影裡第 10 名同樣得 1 分。 |
| 積分與距離 | 最快圈 | 2023 規則 | 最快圈的車手以前 10 名完賽時加 1 分；衝刺賽與未達一半距離的正賽不加。 |
| 積分與距離 | 衝刺賽積分 | 2023 規則 | 前 8 名得 8-7-6-5-4-3-2-1 分。電影賽季沒有衝刺賽。 |
| 積分與距離 | 提前結束的正賽 | 2023 規則 | 綠旗下不到 2 圈不給分；未達 25%、50%、75% 距離時，第 1 名分別得 6、13、19 分，達 75% 給全部積分。 |
| 積分與距離 | 時間上限 | 2023 規則 | 正賽最長 2 小時、衝刺賽 1 小時，連同中斷時間最長 1.5 倍；時間到後再跑一圈。 |
| 排位 | 三節排位 | 2023 規則 | 22 > 16 > 10 台，各節 18、15、12 分鐘；衝刺排位 12、10、8 分鐘。 |
| 排位 | 排位前 10 名 | 2023 規則 | 進入 Q3 的 10 台車。沒有排位賽時以發車順序認定。 |
| 輪胎 | 輪胎套數 | 2023 規則 | 正賽每位車手有全新硬胎 2 套、全新中性胎 2 套、排位用過的軟胎 2 套、半雨胎 4 套、全雨胎 3 套。 |
| 輪胎 | 保留的新軟胎 | 電影 | 排位沒進前 10 名的車手多留 1 套全新軟胎。2023 年規則相同：這套是留給 Q3 的。 |
| 輪胎 | 用過的軟胎 | 本作 | 排位用過的軟胎已跑 3 圈、磨耗 12%。以軟胎起步時裝用過的，新軟胎留在車庫。 |
| 輪胎 | 重複使用 | 2023 規則 | 換下來的胎留在車庫，磨耗照算。再裝同一套就是舊胎；換胎時裝該配方磨耗最少的一套。 |
| 輪胎 | 耐力賽套數 | 本作 | 耐力賽的輪胎套數是正賽的 2 倍。 |
| 輪胎 | 兩種乾地配方 | 2023 規則 | 開啟強制進站時，沒用過雨胎的車手至少要用 2 種乾地配方，否則取消資格。衝刺賽不適用。 |
| 輪胎 | 紅旗結束時的配方規則 | 2023 規則 | 比賽在紅旗下結束、來不及用到第二種乾地配方的車手加 30 秒，不取消資格。 |
| 輪胎 | 單套圈數上限 | 2023 規則 | 只有卡達站（盧賽爾）：每套胎最多跑 18 圈，排位的圈數也算，超過取消資格。摩納哥沒有特別規定。 |
| 起跑 | 暖胎圈落後 | 電影 | 暖胎圈落後前車超過 400 公尺的車（玩家或 AI）改從維修道起跑，等全場通過出口才放行，發車格空著。落後 200 公尺時先提醒。 |
| 罰則 | 維修道超速 | 2023 規則 | 限速線之間超速罰 5 秒。 |
| 罰則 | 賽道界線 | 2023 規則 | 四輪全部越過白線記 1 次並取消該圈成績；前 3 次警告，之後每次罰 5 秒。 |
| 罰則 | 違規超車 | 2023 規則 | 安全車、虛擬安全車、黃旗區段或暖胎圈超車，須在 10 秒內讓回，否則罰 5 秒。超越安全車時每過 10 秒沒退回就罰一次。 |
| 罰則 | 罰秒執行 | 2023 規則 | 下次進站時先原地停滿罰秒再作業；沒有進站就加到總時間。紅旗期間不能執行。 |
| 罰則 | 造成碰撞 | 本作 | 不罰秒。賽會只審查並公布結果。 |
| 罰則 | 完成距離 | 本作 | 沒有 90% 距離的門檻：看到方格旗的車都算完賽。 |
| 旗號與 DRS | 黃旗 | 電影 | 出事的計時段揮黃旗，該區段不得超車、不能用 DRS；車停在賽道上時為雙黃旗。 |
| 旗號與 DRS | 最後一圈出事 | 電影 | 領先車已在最後一圈時，只揮當地黃旗，不再出動安全車。 |
| 旗號與 DRS | 藍旗 | 電影 | 被套圈的車必須讓路。領先車緊跟在後時連續經過 3 個旗站仍不讓，罰 5 秒。 |
| 旗號與 DRS | 旗站 | 本作 | 旗站約每 500 公尺一座。後方領先車在 1.2 秒內才計次。 |
| 旗號與 DRS | 黑橘旗 | 2023 規則 | 前翼損傷達 60% 或尾翼達 50% 必須進站；第 2 次通過終點線前沒進站就取消資格。 |
| 旗號與 DRS | DRS | 2023 規則 | 起跑或重新起跑 2 圈後開放（衝刺賽 1 圈），偵測點落後前車不到 1 秒才能用；路面太濕時停用。 |
| 虛擬安全車 | 虛擬安全車 | 2023 規則 | 最短時間比正賽圈速慢 30% 到 40%。每個旗站區段至少要有一次高於它，通過兩條安全車線（出動 10 秒後）與轉綠旗時也要，否則罰 5 秒。 |
| 虛擬安全車 | 虛擬安全車結束 | 2023 規則 | 最短 20 秒；宣布結束後 10 到 15 秒轉綠旗。 |
| 安全車 | 安全車期間進站 | 電影 | 損失約為平時的 50%。維修道不關閉。 |
| 安全車 | 在安全車後完賽 | 2023 規則 | 比賽可以在安全車後結束：最後一圈安全車進維修道，順位維持到方格旗。 |
| 安全車 | 安全車出動 | 2023 規則 | 一出動就開出維修道，不等領先車。它前方到領先車之間的車看到綠燈要超過它，繞一圈接到隊尾。 |
| 安全車 | 安全車最短時間 | 2023 規則 | 每台車第 2 次通過維修道入口線之前都有最短時間，以比安全車快 8% 的配速計算，跟在安全車後面的車不會低於它。判罰和虛擬安全車相同。 |
| 安全車 | 安全車後列隊 | 2023 規則 | 領先車和其他車都在安全車後列隊、間距不超過 10 個車身，安全車才會進站。事故清除後最多再等 3 圈的時間。 |
| 安全車 | 短程賽的事故清理 | 本作 | 只縮短事故清理的時間：15 圈以上照常，越短越快，最多減為 50%。安全車的步驟不變。 |
| 安全車 | 被套圈的車解套 | 2023 規則 | 列隊後，被套圈的車要超過領先圈的車和安全車，安全車在下一圈結束時進站。安全車進站後剩不到 3 圈，或路面太濕時不解套。 |
| 安全車 | 安全車後重新起跑 | 2023 規則 | 安全車進維修道後由領先車帶隊，每台車自己通過終點線後才能超車。 |
| 安全車 | 隨機事故 | 本作 | AI 撞車、故障與碎片每場平均 0.6、1.4、3 次（少、標準、多）。關閉時沒有事故與安全車。 |
| 碰撞與碎片 | 碰撞與碎片 | 電影 | 任何車（玩家或 AI）的碰撞都可能留下碎片。撞牆從 8,000 N·s、車與車從 5,000 N·s 起算；越重越可能出動安全車。 |
| 碰撞與碎片 | 碰撞出動上限 | 本作 | 碎片引發的安全車與虛擬安全車，每場最多 1、3、4 次（少、標準、多），之後只揮黃旗。賽車停在危險位置時不受此限。電影的匈牙利站是 3 次。 |
| 碰撞與碎片 | 路邊標誌 | 電影 | 緩衝區的泡棉標誌一撞就碎。碎片 35% 出動安全車、35% 虛擬安全車，其餘黃旗。 |
| 紅旗 | 紅旗與剩餘圈數 | 電影 | 剩 3 圈以上時中止後重新起跑，所以可能只剩 3 圈決勝負；剩不到 3 圈就在該處結束比賽。 |
| 紅旗 | 回到維修道 | 電影 | 減速開回維修道，停在路上不動的車退賽。最多等約 2.2 圈的時間，玩家的車都停好 15 秒後也不再等；那時還在行駛的車都視為已到。 |
| 紅旗 | 十分鐘 | 電影 | 全部到齊後計時 10 分鐘，只能在維修道內修車、換胎。遊戲以 40 倍速計時。 |
| 紅旗 | 撞毀的車 | 本作 | 懸吊斷裂等終結性損傷不修復，也不參加重新起跑。其他損傷全部修好。 |
| 紅旗 | 重新起跑 | 電影 | 安全車帶一圈暖胎圈，再回到發車格，熄燈靜止起跑。路面濕時（2023 年規則）改為滾動起跑，暖胎圈不計圈數。 |
| 紅旗 | 保留圈數 | 2023 規則 | 順位與落後圈數以中止時為準，領先圈的車都從同一圈重新起跑。 |
| 紅旗 | 紅旗機率 | 本作 | 嚴重的 AI 撞車有 5%（標準）或 15%（多）改為紅旗。完整損傷時，玩家單獨撞毀車輛一定是紅旗。 |
| 賽會 | 賽會審查 | 電影 | 車與車碰撞達 2,500 N·s 就公告審查，約 12 秒後公布結果。 |
| 賽會 | 輪胎是否在賽道上 | 電影 | 看碰撞時雙方是否至少有一個輪胎留在賽道上：都有就是賽道事件；四輪都在外的車記錄在案。 |
| 賽會 | 審查結果 | 電影 | 通常是賽道事件，不予處分。任何結果都不罰秒。 |
| 車隊指令 | 車隊指令 | 電影 | 車隊可以請車手讓隊友通過、壓住後方車陣或把位置還給隊友，玩家也能這樣要求隊友。玩家不照做沒有處罰。 |
| 車隊指令 | 維持名次 | 本作 | 最後 5 圈（短程比賽為最後 20%），前 10 名內相鄰的兩位 AI 隊友不互相攻擊。 |
| 車隊指令 | 讓車期限 | 本作 | 收到讓車指令的 AI 車手在 60 秒內讓隊友通過。 |
| 進站 | 換胎時間 | 電影 | 順利的換胎約 2.4 秒，修車與罰秒另計。 |
| 進站 | 換胎失誤 | 電影 | 偶爾輪槍卡住（約 7 秒，平均 3%）或千斤頂失靈（約 9 秒，平均 1%）。 |
| 進站 | 維修組實力 | 本作 | 失誤機率依車隊實力是平均的 0.4 到 1.6 倍，強隊較少。車一停下就決定，與名次無關。 |
| 策略 | A、B、C 計畫 | 電影 | 每台車賽前都有三套計畫：A 最快；B 停站次數或用胎不同；C 等安全車，等不到就拉長第一段，最後以較新較軟的胎進攻。每圈依實際磨耗更新。 |
| 策略 | AI 的計畫 | 本作 | AI 用同樣的三套計畫。多數跑 A，起跑位置越後面越可能賭 C；比最快的計畫慢 6 秒以上就不選。 |
| 策略 | 假進站 | 電影 | 玩家可以叫維修人員出來假裝要進站。前後 2.5 秒內、快到進站時段的 AI 車手可能跟著進站，同一場用越多次越沒人信。 |
| 策略 | 進站策略 | 本作 | AI 以自己剩下的胎計算不停到 4 停的總時間，磨耗 72% 前進站，最後一段可到 82%。 |
| 錦標賽 | 賽季目標 | 電影 | APXGP 的兩台車在九站內要贏得 1 場正賽，否則車隊遭出售。駕駛其他車隊時，目標是車手冠軍。 |
| 錦標賽 | 各站天氣與時間 | 2023 規則 | 每站的天氣與當地起跑時間依 2023 年那一站的正賽。阿布達比從日落跑到入夜，拉斯維加斯是夜賽。 |
| 錦標賽 | 升級套件 | 電影 | 第 1 站起，APXGP 裝上新的前翼、尾翼、底板與懸吊。 |
| 錦標賽 | 戰鬥底板 | 電影 | 第 4 站起 APXGP 改用戰鬥底板：跟車時的下壓力損失從一般的 1.25 倍降到 0.75 倍，風阻多 1.5%。 |
| 錦標賽 | 底板停用 | 電影 | 第 8 站賽前有人檢舉，APXGP 必須裝回先前核准的舊底板；下一站查明後恢復使用。 |
| 錦標賽 | 車隊處分 | 電影 | 任何車隊在最近 3 站因碰撞造成 3 次安全車或紅旗，下一站兩台車都從最後面起跑。只罰一站，之後重新計算。 |
| 錦標賽 | 臨時換人 | 電影 | APXGP 有三位車手、兩個車位。排位前可以自由調整；排位後還能換一位車手，那台車從最後面起跑。 |

## 4. 原創內容清單

### 4.1 賽道（track agent 設計控制點；全部虛構）
| id | 名稱 | 環境 | 時段 | 特色 | 目標長度 |
|---|---|---|---|---|---|
| `porto-lumen` | 流明港街道賽 Porto Lumen Street Circuit | city（港口街道） | night | 街道賽，牆近，90° 彎多，港邊長直道 | 4.4–4.8 km，寬 12 |
| `mirage-sands` | 蜃樓沙漠賽道 Mirage Sands Autodrome | desert | dusk | 兩條超長直道 + 重煞髮夾彎，柏油緩衝區 | 5.2–5.5 km，寬 15 |
| `highland-ridge` | 高原嶺賽道 Highland Ridge Raceway | temperate | day | 高速連續彎、起伏（±10 m）、碎石區 | 5.5–5.9 km，寬 13 |
| `koyo-hills` | 紅葉丘陵賽道 Kōyō Hills Circuit | autumn | day | 技術型 S 彎、髮夾彎、起伏 | 4.9–5.2 km，寬 12 |
| `isola-verde` | 翠島海岸賽道 Isola Verde Coastal Circuit | coastal | day | 中速彎、減速彎組、海岸線 | 4.3–4.6 km，寬 13 |

- 控制點 `points[0]` 位於主直道正中央（起終點線）；主直道（含延伸）≥ 900 m，維修道入口/出口都在主直道範圍內。
- 不得自我交叉；非相鄰路段中心線距離 ≥ 兩側半寬總和 + 12 m；最小彎道半徑 ≥ 15 m。
- 每條 2–3 個 DRS 區；3 個計時段；反向佈局自動換算 DRS、計時段、維修道。

### 4.1b 真實賽道（`TrackDef.real` 有值）
下表 13 條在 `src/data/tracks/real/*.ts`；其餘 27 條由 `src/supernova/seasonTracks.ts` 在開機時加入。清單順序為 `SEASON_CIRCUITS`（電影的九站、2023 年其他分站），再來是其他場地。

| id | 名稱 | id | 名稱 | id | 名稱 |
|---|---|---|---|---|---|
| `shanghai` | 上海國際賽車場 | `suzuka` | 鈴鹿賽道（立體交叉） | `bahrain` | 巴林薩基爾賽道（夜賽） |
| `monaco` | 摩納哥市街賽道（街道、隧道） | `silverstone` | 銀石賽道 | `spa` | 斯帕-法蘭柯香賽道 |
| `monza` | 蒙札賽道 | `singapore` | 濱海灣市街賽道（街道、夜賽） | `cota` | 奧斯汀賽道 |
| `interlagos` | 英特拉格斯賽道 | `las-vegas` | 拉斯維加斯大道賽道（街道、夜賽） | `yas-marina` | 亞斯濱海賽道（黃昏） |
| `sepang` | 雪邦國際賽車場（熱帶，昔日分站） | | | | |

- 幾何以 `tools/import-circuit.ts` 從 OpenStreetMap + DEM 匯入；DRS、計時段、維修道依 2025 資料；地標用 `real.features`
  （名稱清單見 `src/render/track/features.ts`）。為遊戲限制做的偏差寫在各檔檔頭。
- 驗收用 `validateTrackDef(def)`（`src/track/validate.ts`，與 `tests/track.real.test.ts` 同一套規則）：長度在官方值 ±2%、坡度 ≤ 20%、
  半徑 ≥ 9 m、路寬 10–16 m、DRS 1–4 區（150–2300 m）、計時段各 15–55%、參考圈速 60–125 s、非相鄰路面邊緣 ≥ 3 m（立體交叉除外）、
  維修區 ≥ 380 m 且曲率 ≤ 1/250。立體交叉：兩段路面在平面重疊且高差 ≥ 6 m 時上層為 `BuiltTrack.deck`。
- 生涯／我的車隊預設「2023 年賽曆」：22 站依當年順序與圈數，六站為衝刺賽週末。「隨機賽曆」每季從所有賽道（真實＋原創，正反向）以存檔種子抽 12 站不重複賽道；原創賽曆 10 站。所有賽道在大獎賽／計時賽／分割畫面都能選。
- 環境（`Biome`）新增 `tropical`（熱帶：油棕、雨林、濕熱霧氣、綠色丘陵），用於雪邦。

### 4.2 遊戲模式與畫面（menus agent；全部 zh-TW）
啟動畫面 → 主選單（錦標賽、大獎賽、計時賽、車手生涯、我的車隊、新星之路（劇情 + 挑戰賽）、雙人分割畫面、設定、成就、製作名單）→
各模式設定頁（賽道選擇含小地圖預覽與反向切換、車隊/車手選擇、圈數、天氣、時段、AI 難度、輔助、賽制）→
賽車設定頁（SETUP_RANGES 滑桿 + 起步胎）→ 載入畫面 → 比賽 → 成績 / 頒獎台 → 下一節 / 重播 / 返回樞紐。
錦標賽頁：下一站（圈數、當地起跑、天氣）、賽季目標（依所選車手的車隊）、車隊動態（底板、碰撞造成的安全車或紅旗、本站消息、換人）、賽程與積分榜；九站跑完有結局對話卡。生涯樞紐：賽程、車手/車隊積分榜、下一站、車手評價、車輛研發（研發點數）。我的車隊樞紐：車隊名稱/塗裝、資金、研發中心（10 個零件依空力/動力/底盤分組的研發專案）、第二車手簽約。兩個樞紐都顯示上站研發報告摘要；研發畫面另列上站研發報告與對手研發進度。

## 5. 模組分工（擁有者只能寫自己的路徑；可讀所有檔案）

| 代理 | 擁有路徑 | 依賴（唯讀） |
|---|---|---|
| track | `src/track/**`, `src/data/tracks/**`, `tests/track*.test.ts` | core |
| physics | `src/physics/**`, `tests/physics*.test.ts` | core |
| render | `src/render/**` | core, track 契約 |
| menus | `src/ui/menus/**`, `src/meta/**`, `tests/meta*.test.ts` | core, data, track 契約, race 契約 |
| hud | `src/ui/hud/**` | core, track/race 契約 |
| audio-input | `src/audio/**`, `src/input/**`, `tests/input*.test.ts` | core |
| race-ai（第二階段） | `src/race/**`, `src/ai/**`, `tests/race*.test.ts`, `tests/ai*.test.ts`, `tests/headless*.test.ts` | core, track, physics |
| integration（第三階段） | `src/app/**`, `src/main.ts`, `index.html`, `src/ui/app.css`；可修正任何模組的整合錯誤 | 全部 |
| net（線上多人，2026-10） | `src/net/**`, `server/**`, `tests/net*.test.ts`（`docs/plans/phase3-online.md`） | core, race, ai, meta, physics 契約 |

規則：
- 保留 stub 的匯出名稱與簽章（可新增匯出、可新增**選用**參數）。stub 的 `NI(...)` 全部要換成真實實作。
- 型檢時其他代理的檔案可能還在施工；只修自己路徑內的錯誤：`bun run typecheck 2>&1 | grep '^src/<你的路徑>'`。
- 每個模組需在檔頭註解說明用途；註解精簡、命名清楚。不留 `TODO`、不留 `console.log`（`console.warn/error` 可用於真正錯誤）。
- 資源釋放：three 的 geometry/material/texture、DOM 監聽器、AudioNode 都要在 dispose/destroy 時清掉。

## 6. 各模組需求與驗收

### 6.1 track
- `buildTrack`：centripetal Catmull-Rom 閉合曲線，取樣間距 ~2 m（`spacing` 可調），算切線、右向量、曲率（+右）、半寬、
  高度（平滑）、路緣石（|曲率| 夠大的彎道兩側或內外側，寬 ~1.2–1.6 m）、緩衝區寬度與材質（街道賽 2–4 m 牆；一般 10–25 m；
  高速彎外側碎石）、**自動夾限緩衝區**避免護欄穿入鄰近路段、維修道幾何（`pit.laneOffset` = side × (halfWidth + ~9)，
  `wallOffset` = side × (halfWidth + ~3)，入口/出口各 ~120 m 漸變）、維修道所在側的緩衝區在維修區範圍內需 ≥ laneOffset + 5。
- 行車線：在路寬內（留 1.3 m 車身邊距）迭代求 `racingLine`（最小化曲率絕對值三次方的積分）；`speedProfile` 用這條賽道的 `referenceCar`
  先算彎道極速，再做正向加速 / 反向煞車兩段傳遞（閉合迴圈收斂），`referenceLapTime` = Σ ds / v。
- `corners`：依曲率與速度谷值偵測彎道並編號。
- `projectToTrack` 有 hint 時只在 ±40 個樣本窗口搜尋，無 hint 用空間格網全域搜尋；回傳 surface（asphalt/kerb/runoff 材質/pitlane）。
- `getLayoutOutline`：正規化小地圖折線。反向佈局：點序反轉、`s=0` 仍是同一條起終點線、DRS/計時段/維修道換算到新方向。
- 測試（`tests/track.test.ts`）：所有佈局都能建置；原創賽道長度在 4.2–6.2 km（真實賽道見 §4.1b）；閉合連續（相鄰樣本距離 ≈ spacing）；不自交且間距符合 4.1；
  投影往返（poseAt→projectToTrack 誤差 < 0.05 m）；原創賽道 referenceLapTime 在 65–110 秒；DRS / 計時段 / 維修道在反向後順序正確。

### 6.2 physics
- 四輪各自的荷重（彈簧、防傾桿、下壓力、縱向與側向轉移）與複合滑移胎力（`carcass.ts`，荷重敏感，力隨胎體彎曲建立，
  低速不需要另一套模型；`body.ts` 每步分 4 小步積分）；翼面依賽道（`trim.ts`）；下壓力隨底板高度、側滑與側傾變化，太低時底板失速、彈跳、觸底（`aero.ts`）；極限由同一套力解出（`limits.ts`），AI、煞車輔助、排位模擬、參考圈速共用；8 速變速箱、轉速、換檔時間、自排升降檔、引擎制動；ERS（120 kW、4 MJ、煞車回收；
  模式 none/medium/hotlap/overtake；`overtakeHeld` 且 `overtakeAvailable` 時 100% 輸出）；
  DRS 開啟時降阻；煞車或離開區域即關閉；`drsAssist` 自動開。
- 輔助：煞車輔助（`assistTargetSpeed`）、ABS、TC（off/medium/full）、自排、限速器（80 km/h）。
- 輪胎：配方基礎抓地（soft 1.0 / medium 0.975 / hard 0.95 / inter / wet）、磨耗（rules 可關；軟胎約 15–20 圈、中性 25–30、硬胎 35–45）、
  溫度窗口（過冷/過熱降抓地）、溼地：光頭胎在 wetness 1 時 ~0.37（浮起），半雨胎約 0.22–0.6 最佳，全雨胎 > 0.6 最佳；每輪胎面／胎體溫度、顆粒化、起泡、煞車碟溫度；草地/碎石低抓地 + 高阻力；路緣石略低抓地。
- 損傷：前翼損傷降低前軸下壓、尾翼降低後軸；`damageMultiplier` 0 時無損傷。
- 油料：質量影響加速；`fuelPerKm` ≈ 0.33 kg/km。
- 尺寸：長 5.6 m、寬 2.0 m、軸距 3.6 m、乾重 800 kg。
- 碰撞：護欄（推回、移除法向速度、摩擦減速、回傳衝量）、車對車（車體各部分的方塊，接觸點的衝量交換含偏航與摩擦、無穿透、輪胎互爬）；被頂起或重撞護欄的車改用六自由度剛體（`physics/wreck.ts`），停下或站回四輪後交還車損與退賽規則。
- 測試（`tests/physics.acceptance.test.ts`）：翼面 0／0.5／1 的極速（無 DRS）345–355／320–332／300–312 km/h、DRS +10–22 km/h；
  0–100 km/h 2.4–2.8 s、0–200 4.4–5.1 s；300→100 km/h 煞車 80–95 m；各速度的側向 g。`tests/physics.test.ts`：右轉向使車往右（yaw 遞減）；
  隨機輸入 60 秒無 NaN；靜止不漂移；溼地抓地符合上述；磨耗率符合；ERS 電量不超出 0..1。

### 6.3 race-ai（依賴 track + physics 完成後）
- `createWorld`：依 config 放車（正賽：起跑線後方雙排錯位，間隔 8 m；計時/練習/排位：從起跑線前 ~400 m 的飛馳圈開始或維修道出口）、
  依圈數加油、AI 狀態、維修區位置（各隊 box 位置）。
- `stepWorld`：燈號（5 燈每秒 1 盞 → 隨機 0.5–2.5 s 熄燈；熄燈前車輛鎖定但可轉速），每步：投影 → AI/玩家輸入 → physics →
  護欄/車對車碰撞（含損傷與事件）→ 計時（圈、計時段、最佳、個人/全場紫綠判定）→ 名次與差距（以檢查點時間估算）→
  DRS（正賽起跑 2 圈後；偵測點落後前車 < 1.0 s；雨天 wetness > 0.4 停用；練習/排位/計時賽自由使用）→
  規則的數值一律讀 `RULEBOOK`（3.1）→ 賽道界線（四輪越界於彎道 → 警告並作廢單圈；3 次後每次 +5 s）→ 維修道自動駕駛（入口→車道→停站→出口，限速，換胎/修翼）→
  天氣演進（預報、雨量、積水滯後、乾燥）→ 方格旗與完賽 → 無線電訊息事件（中文原創）。
- AI：沿 `racingLine` + `speedProfile` 的 pure-pursuit 轉向與速度追蹤（依難度/技能/輪胎/天氣/燃油調整）、超車（側移 2.5–3.5 m 並保持）、
  防守、跟車避撞、煞車點誤差（依 consistency）、DRS/ERS 使用、進站策略。第 2 階段（`docs/plans/phase2-ai.md`）：循跡煞車、路緣石、
  配速模式、自然失誤、溼地差距；進攻階段（假動作、交叉超車）、DRS 列車、防守規則；比賽時間模型（不停／1–4 停，磨耗上限 0.72／0.82，
  不進入 0.85 懸崖）、undercut／overcut／cover、安全車／VSC 進站（新胎下限保護）、天氣預報、A／B／C 計畫、假進站、車隊指令（玩家會被請求，不照做沒有處罰）。
  進站損失 `estimatePitLoss` 在 race 契約（MFD 與 AI 共用）。
- 可重現：同 seed、同輸入 ⇒ 完全相同結果；`snapshotWorld` 後分別推進兩份應完全一致。
- 測試：每個佈局 20 台 AI 跑 3 圈（難度 90，晴天）：全部完賽、無 NaN、沒有車卡住 > 10 s、最佳圈在 referenceLapTime 的 0.95–1.25 倍、
  有超車事件；雨天一場（有人換雨胎）；進站流程（停站時間與損失 18–32 s）；賽道界線罰則；DRS 規則；決定性測試；排位模擬排序合理。

### 6.4 render
- `GameRenderer`：WebGLRenderer、ACES tone mapping、sRGB、陰影（品質分級）、像素比 × resolutionScale、resize。
- 賽道場景（依 biome / timeOfDay / weather）：天空（three addons Sky 或漸層天球 + 太陽/月亮）、霧、地形高度場（`heightAt`）、
  柏油帶（canvas 噪聲貼圖、白邊線、起跑格線、方格起終點線）、紅白路緣石、草地/碎石/柏油緩衝區、護欄（輪胎牆/鋼板護欄/水泥牆 + 防護網）、
  維修道（路面、維修牆、車庫建築與 11 個隊伍車庫、維修格）、起跑燈架（5 組紅燈，依 frame.startLights）、看台 + 觀眾（instanced）、
  樹木/仙人掌/路燈/建築（依 biome，instanced）、原創虛構廣告看板、煞車距離牌（100/150/200）、DRS 區標線、彎道標誌、夜賽燈柱。
  柏油上有沿行車線、煞車區較深的膠痕帶（`rubberIntensity`）；medium 以上柏油/路緣石/草地/碎石/水泥牆加程式化法線與粗糙度細節貼圖（溼地降低法線強度）。
- 維修站人員（`render/track/pitCrew.ts`，編排為純函式 `pitCrewMath.ts`）：每個維修格 16 人（每輪風槍/拆胎/裝胎、前後千斤頂、兩名扶車），隊色 instanced；
  閒置時在車庫前排成兩列，隊車進維修道時就位，停站時依時間軸頂車（車身抬高）→ 拆胎 → 裝胎 → 放車，放行時退開；離維修區 420 m 外隱藏。
- 行車線顯示（off/corners/full，綠→黃→紅依加減速）。
- 車模（程式化，全部 three geometry；合併同材質以降低 draw call）：2022–2025 地效世代的通用車（2.0 m 寬、3.6 m 軸距、
  前 305／後 405 mm 18 吋胎；只有尾翼 DRS 會動）。單體殼、鼻錐、四片式前翼 + 端板、前後懸吊連桿、輪胎（側壁配方色環）+ 封閉輪蓋（散熱縫，
  煞車時碟片發紅光）、前輪整流罩與小翼（隨轉向）、側箱、引擎蓋 + 鯊魚鰭、進氣口、Halo、車手頭盔、底板 + 擴散器、
  尾翼（主翼 + DRS 翼片 + 梁翼、雙鵝頸支柱）、雨燈（雨天閃爍，含尾翼端板與車尾側燈）、後視鏡、
  方向盤（座艙鏡頭）、塗裝（canvas 貼圖：三色 + 圖樣 + 車號 + 隊名縮寫）。前輪轉向、輪子轉動。
  WebGPU 賽事用同一份設計數值另建車模（`supernova/car/*`），完整／中／遠三級最多 80,000／20,000／7,000 個三角形。
  各隊車身概念（`render/car/designs.ts`，依車隊 id——代號在兩份名單間會重複；虛構車隊、2023 年 10 隊與 APXGP、名單包常見的其他真實車隊各有設計，自建車隊與其他 id 用基本款）：
  鼻錐接主翼（長鼻）或第二片翼片（短鼻）、鼻寬與高度、側箱進氣口（橢圓／扁長／上唇前伸／窄高）、側箱頂部下洗斜度與溝槽、下切深度與寬度、
  引擎蓋散熱鼓包、散熱鰓、鯊魚鰭高度、側箱頂百葉、空氣盒進氣大小、前翼端板（下潛翼／雙翼片／方形踏板／無附加翼片）、尾翼端板導流折線、
  前後懸吊推桿或拉桿；幾何依設計快取共用。側箱溝槽只有 WebGPU 車模畫出。
  外露碳纖維的塗裝版面（`arrow`／`sweep`／`tail`／`shard`／`duo`／`flank`／`solid`／`blend`）在下半車身留碳纖維（車身至少 55% 有噴漆），
  碳纖維區同時烤進該版面的表面貼圖（共用，每種版面一張）而有碳纖編織紋；霧面／緞面／亮面漆（真實車隊依公開照片近似配色）。
  損傷外觀（`render/car/carDamage.ts`，依 `CarRenderState.damage`）：受損角 `damage.corner`（`CarPhysicsState.damageCorner`）＝損傷比之前
  所有撞擊加總還多的那次撞擊的接觸角（撞牆取朝牆的那一角、車對車取實際接觸點；懸吊彎了以後只看懸吊彎曲量，撞斷後固定，懸吊完好時看翼／底板損傷）。
  前翼先往受損角那側彎垂、超過 0.5 斷裂缺件；尾翼翼片下垂並往該側扭曲；懸吊受損時受損角的車輪外傾/偏擺/外推、車身往該角下沉，
  幅度與損傷成正比（和抓地損失一樣線性），損傷到 1 撞斷時才變成斷裂姿態（線上快照的損傷量化也不會把未斷的懸吊送成 1）；漆面刮痕與裸露碳纖維隨損傷與每次重擊累積（整場保留，進站只換翼）。
  幽靈車半透明。
- 特效：雨滴（跟隨鏡頭）、溼地水霧（車後）、輪胎煙（鎖死/打滑）、碰撞火花、碰撞碎片（重擊噴出碳纖維/塗裝碎片，翼片斷裂掉落大塊殘骸，彈跳後留在路面一段時間）、
  刹車碟發光、溼路面反光（降 roughness）。
- 鏡頭：chase / chaseFar / tcam / cockpit / nose / tv（電視轉播：沿賽道固定機位自動切換），後視（lookBack），追焦沿賽車線的方向看、速度感 FOV、可選震動、強度可調的速度模糊（只有 WebGL：post chain 徑向模糊，隨跟隨車速增強，0% 關閉，電視鏡頭不套用）。
- 分割畫面：每個 ViewSpec 各自相機與 viewport（scissor），CSS 座標左上原點。
- `ShowroomScene`：轉台展示車 + 頒獎台模式，車輛網格與 WebGPU 賽事相同（`showCar.ts`）。
- 品質：low/medium/high/ultra 影響陰影解析度、物件密度、特效數量；20 台車 high 畫質目標 60 fps（draw call < 500）。
  另含：軟陰影半徑（`shadowRadius`）、柏油貼圖解析度、表面細節貼圖（medium 起）、場景反射探針（medium 起，從賽道上方擷取場景做環境反射，
  失敗則退回天空）、環境光遮蔽（high/ultra，GTAO 乘在場景上，依時段/雲量調整，正交鏡頭不套用）；post 另有輕微色散與底片顆粒（座艙鏡頭不加色散）。
- 寫實景觀（參考 napali 的程式化畫法，各 biome 保留自己的風格；high/ultra 全開、medium 簡化、low 不變）：
  - 空氣透視（`aerialHaze`，medium 起）：post 的 grade pass 從深度重建視線，積分隨高度遞減的指數霧（濃度 = `HAZE_FOG_K` / 環境霧距）、
    透射偏藍、陡視線的霧色偏天頂、朝太陽的前向散射；開啟時場景本身的線性霧關閉。雲影：天空雲層噪聲沿太陽方向投到地面。
    天空漸層與調色（分離色調、輕微銳化）依 napali 的參數。分割畫面與直接繪製仍用場景霧。
  - 地形：遠處貼圖淡出成平均色、世界尺度明暗與乾枯斑塊、陡坡露土/岩（依 biome 岩色）、草皮依 biome 降低飽和度與亮度（`GROUND_SATURATION` / `GROUND_VALUE`）。
    臨海賽道（medium 起）的沙灘有隨浪來回的濕沙帶與白沫；海面三層尺度波浪法線、遠處粗糙度漸增、朝向鏡頭的浪側透出青綠色。
  - 遠景山脈（`patchBackdropLand`，medium 2 / high 4 / ultra 5 個八度）：沿坡往下、會蜿蜒的侵蝕溝槽（解析梯度傾斜法線）、
    溝底變暗、陡面露出帶狀岩層、植被呈樹冠斑駁；有空氣透視的畫質改用真實地表色（遠方的藍由大氣加上）。沙丘與人造物不套用。
  - 植被：樹冠改為程式化葉片貼圖集（闊葉、羽狀棕櫚葉、針葉）的 alpha 卡片 + 樹冠尺度法線與烘焙遮蔽，包覆光照、逆光透葉、隨風擺動；
    medium 起植被較密（`VEGETATION_LUSH`）、成林比例較高（`CLUSTER_SHARE`）；離賽道走廊 `VEGETATION_DETAIL_MARGIN`（60 m）以外的植物
    與密林/棕櫚園地標（ultra 除外）用精簡樹冠（一顆核心、一半葉片卡），high 場景維持在 100 萬三角面內。
- 車輛材質（`carSurfaceDetail`；high/ultra 完整、medium 只有編織明暗、low 不變）：碳纖維/緞面碳纖維區塊為 2×2 斜紋編織
  （車身座標三平面投影、兩個纖維方向不同明暗、tow 圓弧法線在透明漆下反光），車漆有金屬漆片（近看閃點）與邊緣加深的 flop；
  輪胎為帶 sheen 的物理橡膠，胎面/胎壁有細顆粒並偏深灰。LOD0 前翼端板加 dive plane 與內側擋板、尾翼端板加百葉片與尾緣條（不超出車寬）。

### 6.5 hud（DOM + CSS，使用 tokens.css 變數，zh-TW）
- 速度（依 units）/ 檔位 / 轉速條 + 換檔燈、ERS 電量與模式、Overtake 指示、DRS 狀態（可用/開啟）、限速器、燃油、輪胎（配方、磨耗%、溫度色）、
  損傷示意、圈數 / 計時段（紫綠黃）/ 目前圈時 / 上圈 / 最佳 / 與最佳或幽靈的即時差、名次、計時塔（全部車輛、差距/間隔切換、進站標記）、
  小地圖（canvas，track outline + 車點）、練習/排位倒數、天氣圖示、無線電訊息、通知（賽道界線、罰秒、最快圈、最後一圈、方格旗）、
  起跑燈號覆蓋、暫停選單（繼續、重新開始、回溯、設定、鏡頭、行車線、結束節次/退賽、離開）、MFD（下一次進站輪胎、Box 請求/取消、ERS 模式）、
  重播控制列、FPS。
- 分割畫面兩個 region 各一套精簡 HUD。只在數值改變時寫 DOM。
- 觸控面板 `TouchDeck`（`touchDeck.ts`）：HUD 的元件，只在觸控模式、單一畫面時出現，跟著 HUD 建立與銷毀；每個控制項都來自 `touchLayout.ts` 的 `TOUCH_CONTROLS`（見 6.9）。
  暫停、重播、離開觸控模式時隱藏並放開所有手指。HUD 隱藏（H）不會隱藏面板。有觸控面板時，操作說明多一頁「觸控」並先開這一頁。
  說出按鍵的文字依輸入模式切換（`data-show-for`，見 6.9）：撞車橫幅的「按 R 回溯」在觸控時是「點「回溯」」、提示列列出觸控操作（`dom.ts` 的 `setModeText` 每種說法寫一個 span）；
  觸控時沒有對應說法的（暫停選單與 MFD 的按鍵提示、觀戰卡的按鍵）直接隱藏。

### 6.6 menus + meta
- 第 4.2 節所有畫面；滑鼠 + 鍵盤（方向鍵 / Enter / Esc）+ 觸控操作；焦點可見；原創視覺（使用 tokens.css，非模仿任何商業遊戲 UI）。
  觸控模式：不顯示按鍵提示（頁尾整列隱藏，高度讓給內容），用頁首的「返回」返回；聚焦即預覽的清單第一下預覽、同一項再點一下才選定（`nav.ts` 的 `tapChooses`）。
- 設定：畫質（五個等級加逐項調整，見下）、FPS、FOV、音量、單位、預設鏡頭、震動、轉向靈敏度、死區、按鍵重新綁定（P1/P2）、HUD 元件開關、
  觸控轉向方式（`Settings.touchSteering`：`drag`／`tilt`／`buttons`，預設 `drag`；觸控模式或手機、平板才顯示）、全螢幕（只在手機與平板）。
  觸控模式不顯示按鍵重新綁定。
- 畫質設定的模型（`src/core/graphics.ts`）：`Settings.quality` 是等級（`low`／`medium`／`high`／`ultra`／`extreme`），`Settings.graphics` 只放玩家自己改過的項目（每項一個等級代號）。
  每個繪圖器有一張表（WebGPU：`src/supernova/render/quality.ts` 的 `WEBGPU_GRAPHICS`；WebGL：`src/render/core/quality.ts` 的 `WEBGL_GRAPHICS`），寫明每項的等級、各等級給的參數、五個等級各用哪一級，以及面板上的文字；
  實際參數逐項由「自己選的，否則跟隨等級」組成。新功能的參數加進表裡某一項或新的一項，面板不必改。`LIVE` 列出每幀讀取的參數，其他參數改變時在背景建新的繪圖器，舊的先畫著。
  沒有第五級的 WebGL 把 `extreme` 當 `ultra`（`webglLevel`）。沒有 `graphics` 欄位的舊存檔由 `readGraphics` 把關過的開關與改過的比例轉成項目。
- meta：`save.ts`（版本化 localStorage、壞資料回預設）、生涯（自創車手 DriverDef id `'player'`、取代所選車隊一位車手、10 站、
  積分（POINTS_TABLE）、車手/車隊積分榜、AI 也依模擬成績累積積分、研發點數）、我的車隊（額外一隊，TeamDef id `'myteam'`、資金、研發專案、
  簽約候補車手；評分固定為基礎車 + 動力單元）、劇情 6 章 + 挑戰賽 6 個（StoryObjective）、計時賽紀錄 + 幽靈、成就 12 項。
- 零件級研發 `meta/development.ts`（車手生涯與我的車隊共用，規格見 `docs/plans/phase1-rnd.md`）：10 個零件各 0–5 級，每級一個研發專案
  （站數、成功率、失敗只得一半效果；每隊同時 2 個）；所有 AI 車隊依車隊積分榜分配的預算整季研發；正賽後 `advanceDevelopment` 推進，
  下一季保留。各隊已達成的效果經 `SessionConfig.development` 傳入 `createCarSpec(team, setup, parts)`（`race/world.ts` 實車與
  `race/qualiSim.ts` 排位模擬／AI 配速都用），全部 0 級時規格與沒有研發時逐欄位相同。
- 週末流程：排位結果 → 依成績（AI 用 `race.simulateLapTimes`）排發車順序 → 正賽。

### 6.7 audio-input
- 引擎：每台發聲車一組合成器（V6 點火頻率 = rpm/60×3 的鋸齒/方波 + 諧波 + waveshaper + 依油門的低通），玩家車 + 最近 4 台 AI（距離衰減、
  簡易都卜勒），座艙/鼻錐/T-cam 為車內音色；輪胎尖叫（帶通噪聲依 slip）、風切（速度）、雨聲、碰撞、換檔、起跑嗶聲、熄燈、方格旗、UI 音效。
  無 AudioContext（無頭）時所有方法安全 no-op。
- 輸入：鍵盤（可重綁）+ Gamepad 標準映射（RT 油門、LT 煞車、左搖桿轉向、A=DRS、X=ERS、B=回溯、Y=鏡頭、LB/RB 降/升檔、Start=暫停、
  Back=MFD、十字鍵上=Box、R3=後視）；數位轉向平滑（含回正）；one-shot 鎖存；P2 路由；視窗失焦時 reset；文字輸入時暫停擷取。
- 觸控：`TouchDriver`（`src/input/touch.ts`，不用 DOM）每幀產生一筆 `TouchReading`（拖曳或體感的類比轉向、手指按住的動作、上一幀以來按下的動作），
  `InputCore.update(dt, pads, touch)` 像手把一樣合併：按下走和按鍵相同的 one-shot 鎖存與佇列，踏板與 ◀ ▶ 走鍵盤的平滑（踏板每秒 8、轉向漸強，每秒 1.75 到 8），
  轉向取鍵盤、手把、觸控三者絕對值最大的一個。觸控只驅動玩家 0；`ControlInput`、物理、連線與重播都沒有改。
- 體感（`src/input/tilt.ts`，純函式）：重力向量轉到螢幕座標，取螢幕平面內的側傾角；螢幕與地平線平行為直行，不需要校正。
  `InputManager` 是 `devicemotion` 監聽與權限狀態（`TiltStatus`）的唯一擁有者，只在選了體感時監聽；常數與狀態見 6.9。

### 6.8 integration（app）
- 入口（2026-12-23 使用者決定：只有一個遊戲）：`index.html` → `src/main.ts`，`?practice=1` 開試車場（`src/supernova/main.ts`），其餘開遊戲（`src/app/boot.ts`）。`f1-formula-supernova/index.html` 只轉址並保留參數。
- 繪圖引擎（`src/supernova/raceView.ts`）：有 WebGPU 裝置時賽事與重播用 WebGPU，每場一張自己的 canvas；沒有裝置、載入失敗或載入途中斷線時改用 WebGL。規則、賽季、賽道與存檔不分引擎。`?renderer=webgl` 強制 WebGL，`?bench=1` 固定用 WebGL。選單、展示間與頒獎台固定用 WebGL。
- `App` 狀態機：boot → menu → loading → session（running/paused）→ results/replay → menu；`#game` canvas + `#ui-root`。
- 固定步長累加器（SIM_DT，每幀最多 8 步），one-shot 輸入只送進第一步；事件每幀 drain 給 HUD / audio。
- 回溯：每 0.5 s 存快照、保留 20 s，倒帶 5 s；重播：30 Hz 錄 RenderFrame，賽後播放（電視鏡頭、拖曳、倍速）。
- 分割畫面、鏡頭切換、暫停、全螢幕（F）、HUD 切換（H）、錯誤覆蓋層（未捕捉錯誤顯示在畫面上）。
- 裝置（`src/app/device.ts`）：`DeviceWatcher` 在 `boot.ts` 裡比 App 先建立，第一次繪製前就寫好根屬性（6.9）；手機轉成直向時 App 自動暫停（和失焦同一條路徑，線上比賽不暫停）。
  全螢幕用 `fullscreenApi`：標準 API → webkit 前綴（iPad Safari）→ 沒有（iPhone Safari）；手機進入全螢幕後嘗試鎖定橫向（瀏覽器支援時）。
  `public/manifest.webmanifest`（`display: fullscreen`、`orientation: any`）與 `index.html` 的 apple／mobile web-app meta 讓 iPhone 從主畫面開啟時沒有瀏覽器介面；沒有 service worker。
- 測試掛鉤：`window.render_game_to_text()`（JSON：模式、節次、玩家車位置/速度/檔位/名次/圈數、前後車、燈號、天氣；註明座標系）、
  `window.advanceTime(ms)`（以 SIM_DT 決定性推進並渲染一次）；URL 快速啟動：`?quick=race|quali|practice|tt|split&layout=<id>&laps=N&weather=<kind>`。

### 6.9 手機與平板（觸控與版面的契約）
- **桌機不變**：主要指標為 fine 的裝置用鍵盤、滑鼠或手把操作時，畫面與行為和加入觸控前相同。這時只有 `html[data-device="desktop"]` 與 `html[data-input-mode]`（`keyboard` 或 `gamepad`），
  沒有 `data-rotate`、`data-fullscreen` 與 `.nvh-root[data-touch]`；token 在桌機的值是 `env()` = 0、`dvh` = `vh`、`--nv-hit` = 0。
  新增的 CSS 規則一律掛在桌機不會有的根屬性或 token 值上。
- **裝置類型**（`DeviceForm`：`desktop`／`tablet`／`phone`）：`src/app/device.ts` 的 `DEVICE_QUERIES` 是唯一寫這些 media query 的地方，每一條都要求主要指標是 coarse，
  所以縮小的桌機視窗不會變成手機。手機只支援橫向，直向時出現轉向提示；平板直向、橫向都可以。iPad 的窄視窗（Slide Over、三分之一寬的 Split View）算平板，
  不會被當成直向手機，也不會出現轉向提示。主要指標為 fine 的 iPad（例如接了觸控板）算桌機，手指點畫面仍會切到觸控模式。
- **根屬性**：CSS 只看這些屬性，不重複寫 media query。

| 屬性 | 值 | 唯一寫入者 | 意義 |
|---|---|---|---|
| `html[data-input-mode]` | `keyboard`／`gamepad`／`touch` | `InputManager`（`src/input/index.ts`），值由 `InputCore.mode` 決定 | 最後一次刻意的輸入：按鍵（文字欄位內除外）、滑鼠按下或移動 → `keyboard`；手把按鈕、十字鍵、扳機或搖桿越過 0.5 的那一刻 → `gamepad`（搖桿飄移不算）；手指或觸控筆按下 → `touch`。開機時手機與平板為 `touch`、其他為 `keyboard`；沒有這個屬性時看起來和 `keyboard` 一樣。選單原本的 `.is-pad` 已刪除 |
| `html[data-device]` | `desktop`／`tablet`／`phone` | `DeviceWatcher` | 裝置類型 |
| `html[data-rotate]` | 有或沒有 | `DeviceWatcher` | 直向的手機：顯示 `.nv-rotate`（「請將手機轉為橫向」，`--nv-z-rotate: 90`，在選單與通知之上、錯誤面板之下）並觸發 `onRotate`，App 自動暫停 |
| `html[data-fullscreen]` | `api`／`none` | `DeviceWatcher` | 只在手機與平板：有沒有網頁全螢幕 API；`none`（iPhone Safari）時設定的全螢幕面板改顯示「加入主畫面即可全螢幕遊玩」，從主畫面開啟時整個面板隱藏 |
| `.nvh-root[data-touch]` | `1` | `TouchDeck` | 觸控面板在畫面上；`hud.css` 依此把計時塔、小地圖、遙測與底部中央區塊移出拇指區 |
| `data-show-for` | `keyboard`、`gamepad`、`touch`，空白分隔 | 寫出說明輸入方式的文字的元件（選單 `keyCap`、提示列、HUD 的 `setModeText`） | `app.css` 的一組規則只顯示符合 `html[data-input-mode]` 的元素 |

- **Token**（`src/ui/tokens.css`）：
  - `--nv-safe-t`／`-r`／`-b`／`-l` = `env(safe-area-inset-*, 0px)`。只有 `tokens.css` 寫 `env(safe-area-inset`（`tests/hud.css.test.ts`、`tests/menus.css.test.ts` 檢查）。
    HUD 根元素整個內縮一次，暫停選單與操作說明改成 `position: fixed` 蓋住瀏海兩側；選單的頁首、內容與頁尾各自加上安全區域。
  - `--nv-vh` = `100vh`，支援時為 `100dvh`。原本寫 `100vh` 的地方一律改用 `var(--nv-vh)`。
  - `--nv-hit` = `0px`，`html[data-device='tablet'|'phone']` 時為 `44px`。只當下限用：`max(<原尺寸>, var(--nv-hit))`，或 `min-height`／`min-width`。
  - 觸控面板的佔位 token 在 `src/ui/hud/touch.css` 的 `.nvh-root[data-touch]`：`--nvt-sys-h`（左上系統列高）、`--nvt-thumb-w`、`--nvt-thumb-h`（拇指區寬高）、`--nvt-gap`。
- **觸控控制項只有一份清單**：`src/ui/hud/touchLayout.ts` 的 `TOUCH_CONTROLS`。一列的欄位：`id`、`zone`（`sys`／`thumbL`／`thumbR`）、
  `kind`（`tap` 按下即觸發、`hold` 按住直到抬起、`pedal` 可滑到同區另一個踏板的 hold、`surface` 拖曳轉向區、`indicator` 體感方向盤、`permission` 啟用體感的按鈕）、
  `action`（`KeyAction`）、`label`、選填的 `how`／`note`／`schemes`（只在哪些轉向方式出現）／`lit`（就緒時發光）／`hint`，以及 `when(ctx)`。
  加一列，面板就畫出這個控制項，「操作說明 → 觸控」頁依 `HELP_GROUPS` 的順序列出它（有 `note` 時附上何時出現），有 `hint` 時前幾場的提示列也列出它，手指按下就送出它的 `KeyAction`。
  另外在 `touch.css` 用 `.nvt-ctl[data-control='<id>']` 指定它在區域格線中的位置。`when` 只能讀 `touchContext()` 算出的 `TouchContext`；需要新資訊就加到那裡。
  `tests/hud.touch.test.ts` 會擋下 `action` 不是 `InputCore` 對手指處理的動作（`LATCH_FOR_ACTION`、`QUEUED_ACTIONS`、`HELD_ACTIONS`）的列。
- **放開手指**：面板隱藏的每一條路徑（暫停、手機轉直向造成的暫停、失焦、分頁隱藏、重播、離開觸控模式、HUD 銷毀）都經過 `TouchPort.setLive(false)`，所有手指放開；
  被放開的手指不會再被接手，要抬起再按。所以暫停前按著踏板的拇指，繼續後要抬起再按一次才會踩下（設計如此，繼續時車不會突然加速）。
  控制項在手指下消失時只放開那個控制項（`releaseControl`），不觸發按下。回溯與重新開始（`InputManager.reset`）只丟掉排隊中的按下，手指保留。
- **體感**：
  - 常數（`src/input/tilt.ts`）：靈敏度 1 時 30° 滿舵（`TILT_LOCK_DEG / steeringSensitivity`，限制在 18–50°）、死區 2.5°、曲線指數 1.2、重力向量低通 τ = 50 ms；
    螢幕平面內的重力比例低於 0.42（往後仰約 65°）開始減弱、低於 0.21（約 78°）轉向為 0 並顯示「請將裝置立起」；讀數低於 3 m/s² 視為平放。
    這些常數與拇指區的佔位 token 都是第一版猜測，還沒在實機上調過（`docs/FEATURES.md` 第 10 節）。
  - 方向：每次開始體感轉向時取第一個可靠的取樣；讀起來上下顛倒時，之後的讀數都轉 180°，並維持這個判斷。所以結果不依賴平台回報的重力正負號，
    也不依賴哪一種橫向握法回報哪一個螢幕角度。
  - 狀態（`TiltStatus`）：`off`（沒選體感，不監聽）、`needs-permission`（iOS，這次載入還沒允許）、`waiting`（已監聽、還沒有取樣）、`active`、
    `denied`、`unavailable`（沒有 API，或 1.5 秒內沒有取樣：`TILT_FIRST_SAMPLE_MS`）、`insecure`（不是安全連線）。
    只有 `active` 時用體感（`effectiveSteering`），其他時候用拖曳。iOS 只在使用者手勢（click、pointerup、keyup；觸控的 pointerdown 不算）裡同步發出的詢問才會顯示：App 的第一個 click（標題畫面「點一下開始」）、設定選「體感」、面板的「啟用體感轉向」三處呼叫 `requestTilt()`，同一次點擊只問一次。
    `denied`／`unavailable`／`insecure` 的說明在 `src/input/index.ts` 的 `TILT_PROBLEM_TEXT`：設定改回原本的轉向方式並顯示說明；存檔裡已經是體感時，HUD 每節提示一次並用拖曳。
- **自動畫質**：`guessQuality(gpu, form)`。iOS 與 iPadOS 把所有 GPU 都回報成「Apple GPU」，所以手機與平板上的「Apple GPU」從中畫質開始（Mac 的 Safari 是桌機，維持高畫質）；
  手機與平板的紀錄鍵是 `<GPU> · <裝置類型>`（`autoRecordKey`）。自動調降的等級保留一天。
- **區網實機測試**：`bun run dev:lan`（HTTP）與 `bun run dev:lan:https`（`vite --mode lan-https`，讀 `tools/lan-cert.sh` 產生、不納入版本控制的 `.cert/lan.key`、`.cert/lan.crt`），步驟見 README「手機與平板」。

## 7. 驗收總則
- `bun run typecheck`、`bun test`、`bun run build` 全數通過，無 three.js 棄用警告。
- 不得留下 stub `NI(...)`。不得有 `any` 濫用（必要時 `unknown` + 型別守衛）。
- 一切文字介面為繁體中文（台灣用語），技術詞可保留英文（DRS、ERS、Box）。
