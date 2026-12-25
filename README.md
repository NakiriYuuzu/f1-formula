# FORMULA NOVA 25｜新星方程式 25

在瀏覽器裡就能玩的開輪方程式賽車遊戲。玩法類型參考商業賽車遊戲常見的模式（單場大獎賽、計時賽、車手生涯、車隊經營、劇情、分割畫面）。
賽季取自電影《F1》：2023 年的 10 支真實車隊加上 APXGP，共 11 隊 22 車；原創劇情「新星之路」保留虛構名單。賽道共 45 條（每條都可反向，共 90 種佈局）：
**40 條依真實賽道佈局重現**，以地名命名，2023 年賽曆的 22 站全部包含在內，加上 5 條原創虛構賽道。
賽車外形重現通用的現代 F1 賽車，不仿製特定車款。車輛模型與音效由程式即時生成；WebGPU 繪圖另用隨遊戲提供的實測地形、衛星影像與材質，執行期不向外部下載資產。

> **聲明**：本作是非商業的同人作品，與任何真實賽車系列、賽事主辦單位、賽道、車隊、車手、贊助商或遊戲發行商都沒有關聯，
> 也沒有取得授權或背書。真實車隊與車手名稱、電影《F1》的 APXGP 與其車手名稱用於辨識名單，模型不含官方標誌、贊助商圖樣或肖像。遊戲中的 DRS、ERS 等詞彙為一般賽車術語。
> 原版 13 條真實賽道的中心線取自 [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright)（ODbL），高程取自 EU-DEM、USGS NED 與 SRTM（經 OpenTopoData）。Supernova 另外使用 Tomislav Bacinger 的 [f1-circuits](https://github.com/bacinger/f1-circuits)（[MIT](public/supernova-circuits-LICENSE.txt)）及 NASA SRTM。

完整內容清單（與 F1 25 的功能對照、場景、玩法、模型、建模方法、賽道與車隊資料、測試結果、已知限制）請見
[`docs/FEATURES.md`](docs/FEATURES.md)；實作規格見 [`docs/SPEC.md`](docs/SPEC.md)。

## 繪圖引擎、賽季與試車場

只有一個遊戲入口：[https://github.yuuzu.net/f1-formula/](https://github.yuuzu.net/f1-formula/)。瀏覽器支援 **WebGPU** 時，賽事與重播用 WebGPU 繪製；不支援、無法建立裝置或載入途中斷線時改用 WebGL。兩者的規則、賽季、賽道與存檔相同。網址加上 `?renderer=webgl` 可強制使用 WebGL。WebGPU 需要本機回環位址或 HTTPS。舊網址 `f1-formula-supernova/` 會帶著原本的參數轉到這裡。

所有進度從頭開始：生涯、我的車隊、錦標賽、計時賽紀錄、幽靈車、「新星之路」、統計、成就、調校與匯入的名單都不讀取舊版存檔，舊存檔仍留在瀏覽器裡、不會刪除。只有裝置偏好（設定與線上多人偏好）會沿用；原版與 Supernova 都玩過的話，用 Supernova 的。

選擇「錦標賽」可跑完電影的九站：銀石、匈牙利、蒙札、贊德沃特、鈴鹿、墨西哥城、斯帕、拉斯維加斯、亞斯濱海。每站都是完整週末（三節練習、三階段排位、正賽），採 2023 年的預定圈數，沒有衝刺賽。預設駕駛 APXGP 的 Sonny Hayes，也可選其他 21 位車手。駕駛 APXGP 時，兩輛 APXGP 要在九站中贏得至少一場正賽，否則車隊遭出售；駕駛其他車隊時，目標是車手冠軍。賽季結束有成功與失敗兩種結局。

電影的賽季事件都成了規則：APXGP 第 1 站裝上升級套件，第 4 站換上跟車更穩的戰鬥底板，第 8 站被檢舉停用、第 9 站恢復。任何車隊三站內因碰撞造成三次安全車或紅旗，下一站兩台車都從最後面起跑。APXGP 的座位可以交給候補車手，排位後才換的那台車從最後面起跑。每站的天氣與當地起跑時間依 2023 年的正賽：贊德沃特有雨，拉斯維加斯是夜賽，阿布達比從日落跑到入夜。

生涯與我的車隊預設使用 2023 年賽曆的 22 站，巴庫、斯皮爾堡、斯帕、盧賽爾、奧斯汀與英特拉格斯為衝刺賽週末。我的車隊是第 12 隊，場上 24 車。三階段排位的 22 車依序剩 16 車、10 車。正賽積分為 25-18-15-12-10-8-6-4-2-1，最快圈的車手若以前 10 名完賽再加 1 分。展示間與頒獎台固定使用 WebGL。

### 正賽進站和賽會指令

[蒙札三圈正賽](https://github.yuuzu.net/f1-formula/?quick=race&layout=monza&laps=3)起跑後按 `M` 選配方，按 `B` 請求進站。開啟進站輔助時，車輛到入口會自動切入。關閉輔助時須自行駛入並控制速度。兩者換完胎都由玩家踩油門出站。摩納哥、贊德沃特與新加坡的維修道限速 60 km/h，其餘賽道為 80 km/h。獨立試車場 `?track=…` 沒有正賽指令或進站服務。

每支車隊有 16 人維修組。追車視角在停穩時切到維修格，離開時恢復。車組等罰秒服完才開始作業。HUD 會顯示正在處理的部位和剩餘時間。支援前翼、尾翼、底板、指定輪位的懸吊及換胎。損壞過重而退賽的車不能靠進站復活。除耐力賽外，正賽不加油。

賽前可以選 A、B、C 三套進站計畫，比賽中在 MFD 更換；MFD 也能假進站，或請隊友讓車、壓住後車。暖胎圈落後前車超過 400 公尺的車改從維修道起跑。

安全車或虛擬安全車出動時，依旗號保持順位。VSC 結束預告後仍須保持非負差值，等綠旗再加速。安全車帶到最後一圈時，保持順位通過終點。紅旗時自己開回維修道，十分鐘內可以修車、換胎，再由安全車帶一圈後重新起跑；剩不到三圈就結束比賽。每位車手的輪胎套數有限，換下的胎再裝就是舊胎。卡達每套胎最多跑 18 圈，排位、安全車和 VSC 的圈數都計入。全部規則和出處在遊戲的「個人 → 比賽規則」與 [docs/SPEC.md](docs/SPEC.md) 3.1。

### 真實地形與畫質

Supernova 的 40 個真實場地都立在實測地形上：賽道旁 2.5 公尺一格，往外每 10 公尺一格到約 3.8 公里，再以每 80 公尺一格延伸到約 31 公里外的地平線，遠山就是當地的山。賽道本身沿用原有的高程，兩側在 10 到 150 公尺內以路堤或路塹接回實測地面。地表依分類畫成草地、林地、農田、裸土、岩石、沙地、鋪面、濕地或雪地，色調取自衛星影像並除去拍攝當時的光影。畫質「高」以上時，賽道旁的草地是一葉一葉的草。樹木與灌木依實測樹冠高度圖逐株種植，沙漠場地數千株，森林場地一百多萬株，樹種依當地林相選擇，落葉樹依比賽日期變色。五條虛構賽道的周邊地形、植被與房屋由程式產生。天空、日月與霧由賽道的經緯度、日期、時刻與天氣計算。車漆反射結合這片天空和鏡頭所跟隨車輛周圍的建築、樹木與燈光。這是每個視角共享的近景取樣，不是每輛車的光線追蹤。

海、港灣、湖泊、河流與泳池依圖資的輪廓畫出，水面高度取自實測地形，河段之間的落差沿河道攤平，碼頭與緊鄰賽道的岸邊是直落水中的牆面。波浪依風速與上風處開闊水面的長度計算，水色依水深與水質而定；岸邊有浪花，下雨時有漣漪，水面倒映天空、建築與燈光。水深沒有實測資料，由離岸距離推估。摩納哥、亞斯濱海、新加坡與邁阿密的碼頭停著遊艇與小船，都是沒有船名的通用船型。

資料放在 `public/geo/`，由 `uv run tools/supernova/bake-geo.py <賽道>` 產生，地理座標來自 `bun tools/supernova/anchors.ts`，`uv run tools/supernova/registration.py` 檢查中心線與實際道路的距離。`uv run tools/supernova/check-geo.py` 以獨立資料檢查全部場地，並輸出對照表與預覽圖；通過時結束碼為 0，參考資料本身有誤的場地連同理由列在該檔的 `ACCEPTED`。40 個真實場地合計約 49 MB。其中 22 個採用各國的地面高程測量，18 個由 30 公尺的 GLO-30 表面模型濾除建築與樹木而得。圖資沒有高度的建築以衛星模型或鄰近建築估算，並在檔案中標明。格式見 `src/geo/codec.ts`，來源與授權見 [CREDITS](public/geo/CREDITS.txt)，建築、水域與道路以 [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) 提供。

建築取自圖資的輪廓與高度，屋頂、立面、陽台和店面依用途、高度與地區產生，不代表實際立面，也沒有商標或可讀的招牌；與賽道、維修區或地標衝突的建築會省略。圖資有看台輪廓的場地依輪廓建立看台，其餘由程式安排。天黑後窗戶、路燈與橋樑亮起。看台、樹木與建築仍是模擬模型，並非實地掃描。圖資也不是賽事當天的紀錄。地面與枝葉材質為 CC0 照片，由 `tools/supernova/ground-textures.py` 與 `foliage.py` 製作，詳見[材質來源與授權](public/supernova/CREDITS.txt)。

### 獨立試車場

主選單的「自由試駕」以 APXGP 的車從[銀石](https://github.yuuzu.net/f1-formula/?practice=1&track=silverstone&team=apxgp)開始。也可以開啟[海岸測試場](https://github.yuuzu.net/f1-formula/?practice=1)，或直接試跑：[斯帕・Ferrari 22 車濕地夜場](https://github.yuuzu.net/f1-formula/?track=spa&team=ferrari&cars=22&wet=1&night=1)｜[鈴鹿](https://github.yuuzu.net/f1-formula/?track=suzuka)｜[馬德里](https://github.yuuzu.net/f1-formula/?track=madrid)。

左上角可切換 **40 條真實賽道** 與海岸測試場。切換後回到新賽道的起點，保留車隊、車數、鏡頭、天候、輔助、駕駛與暫停狀態。小地圖顯示位置、模擬圈長與圈內進度。網址可用 `?track=ID` 指定場地，省略或不認得時進入 `coast`。

| 場地 | `track` ID |
| --- | --- |
| 2023 年賽曆（電影的九站在前） | `silverstone`、`hungaroring`、`monza`、`zandvoort`、`suzuka`、`mexico-city`、`spa`、`las-vegas`、`yas-marina`、`bahrain`、`jeddah`、`melbourne`、`baku`、`miami`、`monaco`、`barcelona`、`montreal`、`spielberg`、`singapore`、`lusail`、`cota`、`interlagos` |
| 其他場地 | `shanghai`、`imola`、`madrid`、`sepang`、`paul-ricard`、`hockenheim`、`sochi`、`nurburgring`、`portimao`、`mugello`、`istanbul`、`magny-cours`、`estoril`、`jacarepagua`、`indianapolis`、`buenos-aires`、`kyalami`、`watkins-glen` |

每個場地提供一條正向練習路線，並非所有歷史場地和歷年改線。中心線平滑後的圈長可能與官方公布值不同。新增 27 條使用每圈 96 個高程樣本，路寬、緩衝區、維修區和地標為近似建模，沒有使用官方雷射掃描。遊玩時不會連線取得地圖。

- 開場為自動試駕。按 **WASD／方向鍵** 或使用觸控按鈕接手，**V** 切回自動。**P** 暫停或繼續，**R** 重置位置。開啟「減少動態效果」時，請先按 **P**。
- **C** 切換追焦、車載、後側、正面長焦、側面、空拍。可直接開啟[蒙札 Red Bull 正面特寫](https://github.yuuzu.net/f1-formula/?track=monza&team=red-bull&camera=front)。**G** 在單車、22 車、20 車間切換並重置。20 車是比較負載用的十隊場景，22 車才包含全部 11 隊。
- **T** 切換乾濕，**N** 切換日夜，**H** 開關循跡與煞車輔助。輔助只調整輸入，所有車都跑同一套 120 Hz 四輪模擬。輪胎負載以 kN 顯示，水霧取決於各輪接地、車速和水深。

試車場使用內建名單的車隊與車號。車鼻、側箱、進氣口、翼片、輪圈和分區漆面依各隊設計建立，並非原廠 CAD 或授權塗裝，不含官方標誌、贊助商圖樣或車手肖像。試車場用於試駕和觀察模型，車群不處理車與車碰撞。若要參加賽事、進入生涯或連線，請回到[主選單](https://github.yuuzu.net/f1-formula/)。

```sh
bun run tools/supernova/export.ts /tmp/supernova-models          # 11 個車隊 GLB + track.glb
bun run tools/supernova/export.ts /tmp/supernova-ferrari ferrari --track=monaco # 單隊與指定賽道
```

在 Blender 以 glTF 2.0 匯入。車隊檔預設使用第一位車手的車號；`wheel_FR_pivot` 控制右前輪旋轉，`hub_FR_pivot` 為不隨車輪自轉的輪座。賽道中的燈架、計時架、車庫等保留獨立群組；指定賽道的檔案含路面、護欄、圍網、燈架、維修區與地標，不含遊戲載入時才產生的地形、建築、看台與樹木。離屏 GPU 檢查見[驗證說明](tools/bench/perf/README.md#supernova-native-webgpu)。

維護資料時才需要執行 `bun run tools/supernova/import-routes.ts /tmp/supernova-route-cache`。工具會核對固定版本的 GeoJSON，透過 [OpenTopoData](https://www.opentopodata.org/datasets/srtm/) 取得高程，並重建 `src/supernova/circuit/routes.json`。已有的下載會從快取讀取。

## 內容一覽

- **主選單**：錦標賽（電影的九站）、快速比賽、大獎賽、計時賽（幽靈車 + 本機排行）、車手生涯（2023 年賽曆 22 站、隨機 12 站或原創賽道 10 站）、我的車隊（第 12 隊、研發與資金）、
  新星之路（6 章劇情 + 6 個挑戰賽）、雙人分割畫面、線上多人、成就（12 項）、設定、製作名單。
- **駕駛模擬**：動態自行車模型、5 種輪胎配方（磨耗、四輪各自的胎面與胎體溫度、顆粒化、起泡、積水浮起）、煞車碟溫度、ERS 4 種模式、DRS、動態天氣與積水、進站、賽道界線罰則、車損、回溯、賽後重播、6 種鏡頭。
- **介面**：全部為繁體中文；滑鼠、鍵盤、Gamepad 與觸控皆可操作節次（手把可操作暫停選單）。手機（橫向）與平板可以用觸控玩，見下方「手機與平板」。
- **背景音樂**：九首即時合成的原創曲，依場景輪流播；也可在「設定 → 音效」改用自己的本機音樂檔，或把自己的音樂檔放進 `public/music/`
  並寫一個 `bundled.json`（`{ "title": "曲名", "file": "檔名.mp3" }`），它就是預設的背景音樂（沒有這個檔案時播原創曲）。
- **本機名單檔**：「設定 → 名單」可匯入自備的 JSON 名單檔（最多 11 隊）取代內建車隊與車手（劇情模式除外），格式見 [`docs/FEATURES.md`](docs/FEATURES.md) 第 7.1 節；
  放在 `public/rosters/default.json` 的名單檔會列在「設定 → 名單」，選了「改用本機名單」才套用。
  名單檔與音樂檔都是玩家自己的檔案，不屬於遊戲內容；`public/rosters/`、`public/music/` 不納入版本控制，包含它們的 `dist/` 請勿公開。

## 快速開始

需要 [bun](https://bun.sh)，以及支援 **WebGL 2** 的瀏覽器（最新版 Chrome、Edge、Firefox 或 Safari，並開啟硬體加速）。
電腦、手機與平板的瀏覽器都可以；在手機或平板上試玩開發版的方法見「手機與平板」。

```sh
bun install        # 安裝依賴（three、vite、typescript）
bun run dev        # 開發伺服器：http://127.0.0.1:5173/
bun run dev:lan    # 同上，但區網內的手機或平板也連得到（HTTP）
bun run dev:lan:https  # 區網 HTTPS（體感轉向需要），先執行 tools/lan-cert.sh
bun run build      # 型別檢查 + 正式建置，輸出到 dist/
bun run preview    # 在本機預覽 dist/ 的建置結果
bun test           # 執行全部自動測試（3,617 個；每個檔案一個行程、8 個並行時約 11 分鐘）
bun run typecheck  # 只做型別檢查
```

`dist/` 使用相對路徑（`base: './'`），可放在任何靜態網站伺服器的子目錄下。請不要直接用 `file://` 開啟 `index.html`，瀏覽器會擋下模組腳本。

## 操控

| 動作 | 鍵盤（P1） | 鍵盤（P2，分割畫面） | Gamepad |
|---|---|---|---|
| 油門／煞車 | W／S（或 ↑／↓） | ↑／↓ | RT／LT |
| 轉向 | A／D（或 ←／→） | ←／→ | 左搖桿 |
| 升檔／降檔 | E／Q | .／, | RB／LB |
| DRS | 空白鍵 | / | A |
| Overtake 加力（按住） | 左 Shift | 右 Shift | L3 |
| 切換 ERS 模式 | X | ; | X |
| 切換鏡頭 | C | \ | Y |
| 後視（按住） | V | ' | R3 |
| 回溯 | R | — | B |
| MFD（進站與 ERS） | M | ] | Back／View |
| 請求進站（Box） | B | [ | 十字鍵 上 |
| 維修道限速器 | L | — | 十字鍵 下 |
| 暫停 | Esc 或 P | — | Start／Menu |
| 全螢幕／隱藏 HUD | F／H | — | — |

- 按鍵可在「設定 → 按鍵（P1）／按鍵（P2）」重新綁定。分割畫面時，P2 清單裡的按鍵只屬於 P2，所以 P1 請用 WASD。
- 選單：方向鍵移動、Enter 確認、Esc 返回，也可以用滑鼠。
- MFD 開啟時：1–4 切換 ERS 模式、5 切換下一組輪胎、6 Box／取消、7 加油量（只有耐力賽）、8 換計畫、9 假進站、0 請求隊友。
- 重播：空白鍵播放／暫停、←／→ 前後 5 秒、↑／↓ 調整播放速度。

## 手機與平板

> 以下功能已經寫好並通過自動測試，但還沒有在真實的手機或平板上跑過，版面也還沒在瀏覽器裡檢查過。見 [`docs/FEATURES.md`](docs/FEATURES.md) 第 10 節。

- **方向**：手機只能橫向玩。手機轉成直向時，畫面蓋上「請將手機轉為橫向」並自動暫停（線上比賽照常進行）。平板直向、橫向都可以；iPad 的窄視窗（Slide Over、三分之一寬的 Split View）也算平板，不會出現轉向提示。
- **選單**：直接點選。觸控時不顯示按鍵提示，返回用頁首右側的「返回」。預覽後再選的清單（賽道、車隊、車手）點第一下預覽、再點同一項才選定。
- **比賽中**：左上是系統列（暫停、鏡頭、MFD、Box、回溯），左下與右下各一個拇指區。油門與煞車在右下，按住就踩，和鍵盤一樣漸進踩到底；一根拇指可以從煞車滑到油門，不必抬起。DRS、升降檔、限速器只在用得到時出現。ERS 模式與進站選項在 MFD 裡點選。完整清單在「暫停 → 操作說明」的「觸控」頁，也見 [`docs/FEATURES.md`](docs/FEATURES.md) 第 3.12 節。
- **轉向方式**（「設定 → 操控與按鍵 → 轉向方式」，比賽中可從暫停選單的「設定」切換）：
  - **拖曳**（預設）：手指在左下區域落下的位置是搖桿中心，左右拖曳轉向。
  - **體感**：像轉方向盤一樣，在螢幕平面上左右轉動裝置。螢幕與地平線平行就是直行，不必校正。煞車移到左下，右下只剩油門。螢幕往後躺得太平時轉向逐漸失效，並顯示「請將裝置立起」。
  - **按鈕**：按住左下的 ◀ ▶，和鍵盤一樣漸進轉向。
- **體感轉向的權限**：iPhone 與 iPad 要先允許網頁使用動作感測器。標題畫面「點一下開始」、在設定選「體感」，或比賽中點左下的「啟用體感轉向」都會跳出詢問；允許之前先用拖曳。被拒絕、裝置沒有動作感測器，或網頁不是 HTTPS 時，設定會改回原本的轉向方式並說明原因；存檔裡已經選了體感時，比賽中提示一次「體感轉向無法使用，改用拖曳」並改用拖曳。
- **全螢幕**：Android 與 iPad 在「設定 → 畫面與 HUD → 全螢幕」切換（手機進入全螢幕時，瀏覽器支援的話也會鎖定橫向）。iPhone 的 Safari 不能讓網頁全螢幕：在 Safari 按「分享 → 加入主畫面」，之後從主畫面的圖示開啟，就沒有網址列與工具列。

### 在手機或平板上試玩開發版

手機或平板要和電腦在同一個區域網路。

- **版面與觸控**（HTTP 就夠）：執行 `bun run dev:lan`，在裝置上開 `http://<電腦的區網 IP>:5173/`。
- **體感轉向**：動作感測器只在安全連線（HTTPS 或 `localhost`）下可用。
  - iPhone 與 iPad：
    1. 執行 `tools/lan-cert.sh`（只需要 `openssl`）。第一次執行會建立本機憑證機構 `.cert/ca.crt`，再簽一張涵蓋這台電腦區網 IP、`<電腦名稱>.local` 與 `localhost` 的憑證到 `.cert/lan.crt`。`.cert/` 不納入版本控制。這個憑證機構有名稱限制，只能簽 `localhost`、`.local` 名稱與私有 IPv4 位址，簽不出公開網站的憑證。
    2. 用 AirDrop 把 `.cert/ca.crt` 傳到裝置，開啟後到「設定 → 一般 → VPN 與裝置管理」安裝描述檔。
    3. 到「設定 → 一般 → 關於本機 → 憑證信任設定」，對「FORMULA NOVA LAN dev CA」開啟完全信任。
    4. 執行 `bun run dev:lan:https`，在裝置上開 `https://<電腦的區網 IP>:5173/` 或 `https://<電腦名稱>.local:5173/`。缺少 `.cert/lan.key` 或 `.cert/lan.crt` 時，開發伺服器不會啟動並提示先執行 `tools/lan-cert.sh`。

    電腦的 IP 變了就重跑 `tools/lan-cert.sh`；憑證機構會保留，裝置不必重新信任。
  - Android（不需要憑證）：用 USB 連接並開啟 USB 偵錯，執行 `adb reverse tcp:5173 tcp:5173` 與 `bun run dev`，在手機上開 `http://localhost:5173/`。

## URL 快速開始

在網址加上參數就能跳過選單直接開賽（測試用）：

```text
http://127.0.0.1:5173/?quick=race&layout=koyo-hills-rev&laps=5&weather=dynamic&ai=90
```

| 參數 | 可用值 | 預設 |
|---|---|---|
| `quick` | `race`（正賽）、`quali`（排位，接著正賽）、`practice`（練習）、`tt`（計時賽）、`split`（雙人分割畫面正賽 + 8 台 AI） | 不帶此參數就是正常開機 |
| `layout` | 真實賽道：上方「獨立試車場」表中的任一 ID；原創賽道：`porto-lumen`、`mirage-sands`、`highland-ridge`、`koyo-hills`、`isola-verde`；加上 `-rev` 為反向 | `silverstone` |
| `laps` | 1–200 | 3 |
| `weather` | `clear`、`overcast`、`lightRain`、`heavyRain`、`dynamic` | `clear` |
| `ai` | 0–110 | 85 |
| `seed` | 任意整數（同一個種子 + 相同輸入 = 相同結果） | 目前時間 |
| `sc` | 正賽事故頻率（黃旗、虛擬安全車、安全車）：`off`（關閉）、`reduced`（減少）、`standard`（標準）、`increased`（增加） | `standard` |
| `redflag` | `1`：正賽嚴重事故可能出紅旗、`0`：不出紅旗 | `1` |
| `formation` | `1`：正賽起跑前先跑暖胎圈、`0`：直接起跑 | `0` |
| `sprint` | `1`：以衝刺賽進行（只限 `race`、`split`；圈數為 `laps` 的三分之一、至少 2 圈，給衝刺賽積分） | 不帶此參數就是一般正賽 |
| `wake` | `1`：正賽空氣動力尾流擬真（吸尾流、髒空氣）、`0`：關閉 | `1` |
| `autopilot` | `1`：玩家車由 AI 控制器駕駛（自動化測試／觀戰用；分割畫面兩位玩家的車都會自動駕駛） | 不帶此參數就由玩家操作 |
| `renderer` | `webgl`：賽事不使用 WebGPU（不需搭配 `quick`） | 有 WebGPU 就用 WebGPU |

無效的值會被忽略並使用預設值。快速開始時 P1 駕駛 APXGP 的 Hayes（分割畫面 P2 為同隊的 Pearce），輔助為「進階」預設。

瀏覽器主控台另有兩個測試掛鉤：`window.render_game_to_text()`（以 JSON 描述目前畫面與節次狀態）與 `window.advanceTime(ms)`（決定性推進模擬）。

## 專案結構

```text
index.html             單一 <canvas id="game"> + <div id="ui-root">
src/
  main.ts              網頁入口：`?practice=1` 開試車場，其餘開遊戲（app/boot.ts：WebGL 2 檢查、選擇繪圖引擎、啟動 App）
  core/                共用型別、數學與座標慣例、預設值（設定、輔助、按鍵、賽車設定範圍）
  data/                電影賽季的名單與賽曆（filmGrid.ts、filmSeason.ts）、虛構車隊與車手（teams.ts）、5 條原創賽道控制點（tracks/）、13 條真實賽道（tracks/real/）
  track/               樣條取樣、行車線、參考速度、彎道、路緣石／緩衝區／護欄、維修道、投影查詢、立體交叉、真實賽道驗證（validate.ts）
  physics/             車輛規格、空力與底板高度、底盤力學、動力系統與 ERS、輪胎、碰撞與損傷
  race/                節次流程、起跑燈號、計時、名次、DRS、進站、罰則、天氣、無線電、成績
  ai/                  AI 駕駛、攻防、進站策略、難度
  meta/                節次組裝、生涯、我的車隊、劇情、賽季、計時賽紀錄、成就、本機存檔
  render/              three.js 渲染：賽道場景、展示間／頒獎台、賽車模型、賽道景物與真實賽道地標、特效、鏡頭
  ui/menus/            所有選單畫面
  ui/hud/              節次 HUD、暫停選單、MFD、重播控制列
  audio/               WebAudio 即時合成的引擎聲、音效與原創背景音樂
  input/               鍵盤、Gamepad、觸控（拖曳、體感、按鈕轉向）、震動
  app/                 App 狀態機、節次執行、回溯、重播、URL 快速開始、測試掛鉤、線上房間控制、裝置判斷（手機／平板、轉向提示、全螢幕）
  net/                 線上多人：連線協定、房主／客戶端節次、大廳、WebRTC、配對客戶端
server/                線上多人的配對伺服器（Cloudflare Workers + Durable Objects，部署見 server/README.md）
tools/import-circuit.ts  真實賽道離線匯入工具（OpenStreetMap 中心線 + DEM 高程 → 控制點；設定在 tools/circuits.json）
tools/lan-cert.sh      區網 HTTPS 憑證（在手機上測體感轉向用，見「手機與平板」）
tests/                 bun 自動測試（物理、賽道、比賽規則、AI、無頭整場比賽、存檔、輸入、音訊、整合、渲染）
docs/SPEC.md           實作規格與原創性規則
docs/FEATURES.md       完整內容清單
progress.md            開發紀錄
```

- 技術：Vite 8、TypeScript 7（strict）、three.js r186、bun。執行期唯一依賴是 three。
- 純邏輯模組（core、data、track、physics、race、ai、meta）不使用 three.js 或 DOM，可以用 `bun test` 無頭跑完整場比賽。
- 進度存在瀏覽器的 localStorage（鍵名以 `formula-nova:` 開頭）；清除瀏覽器資料會刪除存檔。

## 線上多人

主選單 → 線上多人：2–4 名玩家（AI 補位），一人建立房間、其他人輸入 6 碼房間代碼加入。房主的電腦模擬整場比賽，玩家之間以 WebRTC 點對點連線。

- **本機測試（不需要伺服器）**：配對方式選「本機測試（同一台電腦的分頁）」，在同一個瀏覽器開兩個分頁（同一個網址，例如 `bun run dev` 的 `http://localhost:5173/`），一個建立房間、另一個輸入代碼加入。
- **跨網路**：部署 `server/` 的配對伺服器（`cd server && bun install && bunx wrangler login && bunx wrangler deploy`，詳見 [`server/README.md`](server/README.md)），把網址填到「配對伺服器網址」，或建置時設定 `VITE_SIGNAL_URL`。
- 限制：沒有 TURN 中繼（嚴格 NAT 可能連不上）、沒有反作弊、斷線不能重新加入。

## 未實作

跨平台連線、VR、HDR、社群工作坊、雲端存檔、反作弊（需要伺服器或專用硬體）。
詳見 [`docs/FEATURES.md`](docs/FEATURES.md) 第 1 節與第 10 節。
