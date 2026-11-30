# VWorld API 확인 기록 — 2026-11-30

공식 문서를 직접 확인한 내용이다. 인증키 값 및 인증키를 포함한 요청 URL은 이 문서에 보관하지 않는다. 문서에서 제공하는 데이터와 현실의 모든 사물을 동일시하지 않는다.

## 2D 형상·속성 API

공통 주소: `https://api.vworld.kr/req/data`.

공통 파라미터: `service=data`, `version=2.0`, `request=GetFeature`, `format=json`, `geometry=true`, `attribute=true`, `size=1000`, `page=1`, `crs=EPSG:4326`. `key`와 인증키 발급 시 등록한 URL을 뜻하는 `domain`은 로컬 환경변수에서만 가져온다. `size` 허용 범위는 1–1000이며 기본값은 10이다. 페이지 번호 기본값은 1이다.

응답의 `response.status`는 `OK`, `NOT_FOUND`, `ERROR`. 전체 결과 수는 `response.record.total`, 현재 반환 수는 `record.current`. 전체 페이지 수는 `response.page.total`, 현재 페이지는 `page.current`, 페이지 크기는 `page.size`. `response.result.featureCollection.features`에서 GeoJSON 객체를 얻는다. 첫 페이지 수신만으로 전체 수집을 주장하지 않는다.

`geomFilter`는 `POINT`, `LINESTRING`, `POLYGON`, `MULTIPOLYGON`, `BOX(minx,miny,maxx,maxy)`를 지원한다. 속성 조건은 `attrFilter=속성:연산자:값`; 여러 조건은 `|`로 연결한다. 연산자는 `=`, `>=`, `<=`, `<`, `>`, `<>`, `BETWEEN`, `LIKE`, `IN`. 단일검색 Y 속성은 공간조건 없이 검색할 수 있다. 단일검색 속성도 공간조건도 없으면 `emdCd`가 필요하다고 명시되어 있다.

| 대상 | 데이터 ID | 확인된 형상·속성 | 공식 상세 문서 |
| --- | --- | --- | --- |
| 종로구 경계 | `LT_C_ADSIGG_INFO` | `sig_cd`, `full_nm`, `sig_kor_nm`은 단일검색 Y. `sig_cd:=:11110`으로 종로구를 지정하고 실제 반환 속성을 확인한다. | [시군구](https://www.vworld.kr/dev/v4dv_2ddataguide2_s002.do?svcIde=adsigg) |
| 건물 | `LT_C_BLDGINFO` | Polygon/MultiPolygon; `height` 건물높이, `grnd_flr` 지상층수, `ugrnd_flr` 지하층수, `bld_nm`, `dong_nm`, `usability`, `strct_cd`, `archarea`, `totalarea`, `useapr_day`. 단일검색 속성 없음. | [건축물정보](https://www.vworld.kr/dev/v4dv_2ddataguide2_s002.do?svcIde=bldginfo) |
| 도로중심선 | `LT_L_N3A0020000` | LineString; `ufid`, `rvwd` 도로폭, `rdln` 차로수, `pvqt` 포장재질, `rdnm` 도로명, `name`, `rddv`, `onsd`. 폭 속성을 이용한 면 생성에 가장 직접적인 자료. | [도로중심선](https://www.vworld.kr/dev/v4dv_2ddataguide2_s002.do?svcIde=n3a0020000) |
| 도로명주소 도로 | `LT_L_SPRD` | LineString; `rn` 도로명. 공식 속성표에 폭 없음. | [도로명주소 도로](https://www.vworld.kr/dev/v4dv_2ddataguide2_s002.do?svcIde=sprd) |
| 교통링크 | `LT_L_MOCTLINK` | LineString; `link_id` 단일검색 Y, `road_name`, `rd_rank_h`, `rd_type_h`, `max_spd`. 공식 표에 폭 없음. | [교통링크](https://www.vworld.kr/dev/v4dv_2ddataguide2_s002.do?svcIde=moctlink) |
| 하천 | `LT_C_WKMSTRM` | Polygon; `riv_nm` 하천명, `cat_nam` 하천분류. | [하천망](https://www.vworld.kr/dev/v4dv_2ddataguide2_s002.do?svcIde=wkmstrm) |
| 공원·광장 등 계획 공간시설 | `LT_C_UPISUQ153` | Polygon; `lcl_nam`, `mls_nam`, `dgm_nm`, `excut_se`, `exc_nam`. 미집행 시설도 있으므로 현존 공원/수목의 실측 자료로 취급하지 않는다. | [도시계획 공간시설](https://www.vworld.kr/dev/v4dv_2ddataguide2_s002.do?svcIde=upisuq153) |
| 도시자연공원구역 | `LT_C_UQ162` | Polygon; `uname`, `sido_name`, `sigg_name`, `dyear`, `dnum`. 구역 경계이며 개별 수목 자료가 아니다. | [도시자연공원구역](https://www.vworld.kr/dev/v4dv_2ddataguide2_s002.do?svcIde=uq162) |
| 산림입지도 | `LT_C_FSDIFRSTS` | Polygon; `toyanghyun`, `name`은 토양형 정보. 개별 수목 높이나 위치를 제공하지 않는다. | [산림입지도](https://www.vworld.kr/dev/v4dv_2ddataguide2_s002.do?svcIde=fsdifrsts) |
| 필지 | `LP_PA_CBND_BUBUN` | 연속지적도. 현황 도로면 또는 지표피복 전체와 동일하지 않다. | [연속지적도](https://www.vworld.kr/dev/v4dv_2ddataguide2_s002.do?svcIde=cadastral) |
| 건물 보조자료 | `LT_C_SPBD` | Polygon; `bd_mgt_sn`, `buld_nm`, `gro_flo_co` 지상층수. 공식 속성표에 실제 높이 없음. | [도로명주소 건물](https://www.vworld.kr/dev/v4dv_2ddataguide2_s002.do?svcIde=spbd) |

전체 [2D 데이터 목록](https://www.vworld.kr/dev/v4dv_2ddataguide2_s001.do)은 확인 시점 158개이며 `pageIndex=1`–`16`으로 조회했다. 레이어마다 최신 갱신일이 다르다. API에 레이어가 있다고 종로구에서 결과가 반드시 반환되는 것은 아니다.

지원 좌표계에는 EPSG:4326, 3857, 5186, 5179 등이 있다. Blender 배치는 기존 장면의 원점·축·단위에 맞춰야 한다. EPSG:3857 길이를 지상 실거리와 동일시하지 않는다.

공식 [행정구역 폴리곤 샘플](https://github.com/V-world/V-world_API_sample/blob/master/%5B2D%EB%8D%B0%EC%9D%B4%ED%84%B0%5D%20%ED%96%89%EC%A0%95%EA%B5%AC%EC%97%AD%EC%9D%84%20%EC%84%A0%ED%83%9D%ED%95%98%EC%97%AC%20%ED%8F%B4%EB%A6%AC%EA%B3%A4%20%ED%91%9C%EC%B6%9C.html)은 `crs=EPSG:3857`과 같은 좌표계의 미터 단위 BOX를 함께 사용한다. 따라서 입력 BOX와 요청 CRS를 일치시키는 사용 패턴은 공식 샘플로 뒷받침된다. EPSG:5186 입력 적용은 이 패턴과 지원 좌표계 목록에 따른 판단이다. 샘플에 포함된 예제 키를 복사하거나 사용하지 않는다.

## 오류의 의미

공식 건축물정보 문서의 오류 표:

- `INVALID_KEY`: 등록되지 않은 인증키.
- `INCORRECT_KEY`: 인증키 정보가 올바르지 않음. 문서 예시는 발급 시 입력한 도메인이 다른 경우.
- `UNAVAILABLE_KEY`: 임시로 인증키를 사용할 수 없는 상태.
- `OVER_REQUEST_LIMIT`: 일일 제한량 초과.
- `SYSTEM_ERROR`, `UNKNOWN_ERROR`: 서버 처리 오류.

`INVALID_KEY`를 특정 데이터셋 권한 문제로 단정할 근거는 없다. 오류 응답 원문은 입력값을 반사할 수 있으므로 로그에는 안전한 상태·오류 코드만 남긴다. 쿼리 전체, 예외의 전체 요청 URL, `.env` 내용은 출력하지 않는다.

## 메시 구현의 의미와 범위

건물 평면 폴리곤을 `height`만큼 돌출한 것은 2.5D 건물 매스다. 실제 지붕 형상·외벽 세부·사진 텍스처·실내 구조가 아니다. 높이가 없을 때 층수로 추정한다면 추정 여부와 기준을 남긴다. 구멍과 MultiPolygon 파트를 보존하고, 분할 질의 경계의 중복 feature ID를 제거한다. 구역 경계와 교차하는 객체의 포함/절단 기준도 기록한다.

현재 2D 목록에서 확인한 레이어 조합으로 종로구 건물·도로·수계·공원 구역 등의 자료 기반 메시를 만들 수 있으나, 가로수·신호등·간판·차량·실내 및 모든 현존 사물을 완전히 복원하는 API라고 주장할 수 없다. 실제 지형의 높이는 별도 표고자료가 필요하다.

현재 공식 메뉴 데이터에서 과거 원시 3D 데이터 API 항목은 찾지 못했다. 과거 공식 문서 주소 `https://www.vworld.kr/dev/v4dv_3ddataguide_s002.do`는 확인 시 시스템 오류를 반환했다. 옛 `XDServer/3DData`/XDO 방식은 이번에 최신 공식 명세 및 현재 이용권한을 확인하지 못했으므로 작동·허용을 주장하지 않는다.

### 현행 WebGL 3의 실제 사진 텍스처 3D Tiles 확인

추가 조사에서 **현행 공식 SDK가 사용하는 3D Tiles 경로로 실제 모델을 받을 수 있음**을 확인했다. 위의 옛 XDO 문서 확인 실패와 별개의 경로다. [공식 WebGL 3 가이드](https://www.vworld.kr/dev/v4dv_opnws3dmap3guide_s001.do)의 초기화 스크립트를 로컬 인증키로 요청해 유효 응답을 확인했다. 인증키가 포함된 응답은 저장하지 않았고 조사용 초기화 스크립트 사본의 키는 제거했다.

SDK의 공개 `VWViewerStartup.v30.min.js`는 [공식 레이어 설정](https://map.vworld.kr/js/ws3dmap/WS3DRelease3/json/vworld.json)을 읽는다. 설정에 명시된 LoD4 건물 루트는 [TG9ENA.json](https://cdn.vworld.kr/TDServer/services/map4/TG9ENA.json)이다. 타일 주소는 이 루트의 `content.uri`/`content.url`을 재귀 추적해서 얻었다. 추측한 내부 주소를 사용하지 않았다. 해당 공식 CDN의 JSON과 B3DM은 확인 시 인증키 없이 HTTP 200으로 제공되며, **CDN에 인증키를 전송하지 않는다**.

`scripts/vworld_3d_tiles.py`는 실제 종로구 행정경계와 타일의 경위도 region을 교차시켜 최하위 LoD4 타일 **4,656개**를 선택한다. 이 중 `Jongno-gu` 경로 4,579개, 경계 인접 구 또는 교량 경로 77개다. 하나의 타일에 여러 건물이 있을 수 있으므로 타일 수를 건물 수로 표시하지 않는다. 같은 설정의 LoD3 `TG9EMw.json` 및 LoD2 `TG9EMg.json`에는 이 경계와 교차하는 타일이 없었다. 각 타일의 실제 메시 좌표로 경계 밖 feature를 추가 제외한다. 이 기준은 경계를 가로지르는 건물 전체를 남기며 경계선에서 삼각형을 절단하지 않는다.

B3DM 1.0의 feature table `RTC_CENTER`, batch table `TD_ID`/`MODEL_NAME`/`__OID__`, 내장 glTF 2.0을 읽는다. 실제 자료에는 Draco 압축 primitive와 일반 glTF accessor primitive가 섞여 있다. DracoPy 2.2.0으로 정점·UV·삼각형·batch ID를 해독하고, [Khronos KTX Software 4.4.2](https://github.com/KhronosGroup/KTX-Software/releases/tag/v4.4.2)의 `ktx extract --transcode rgba8`로 KTX2/BasisU 사진 텍스처를 PNG로 변환한다. [공식 extract 명세](https://github.khronos.org/KTX-Software/ktxtools/ktx_extract.html)를 따랐다. 설치 프로그램은 실행하지 않았으며 `.vworld-cache/3d-tools`에 portable 실행파일을 풀어 사용했다. 원본 JPEG/PNG 텍스처는 그대로 보존한다.

검증 샘플 `B_4_143_285.b3dm`은 61,360 bytes, 정점 670개, 삼각형 346개다. 사진 텍스처를 포함한 호환 GLB는 약 316KB다. 원 정점에 RTC_CENTER를 더한 좌표를 EPSG:4978로 해석하면 경도 126.977563–126.977800, 위도 37.569660–37.570026, 높이 28.982–65.759m로 공식 타일 region 안에 놓인다. glTF의 루트 -90° X 회전과 3D Tiles의 Y-up→Z-up 변환이 상쇄되는 구성임을 확인했다.

`.vworld-cache/3d-ready`는 원 ECEF delta 좌표를 보존한 GLB와 metadata이며, `.vworld-cache/3d-local`은 기존 장면에 직접 배치할 GLB다. 후자는 EPSG:5186의 North/East와 원점 `(197897,552531)`, 높이 기준 `42.521392m`를 이용해 glTF 축 `[North-552531, height-42.521392, East-197897]`으로 변환했다. Blender 기본 import 결과는 `[North-552531, -(East-197897), height-42.521392]`다. 원본 node 회전은 제거하고 법선은 Blender가 다시 계산하도록 한다. 이 높이는 원 3D Tiles의 ECEF에서 얻은 타원체고이며, 보완 지형의 SRTM 계열 높이와 수직 기준이 완전히 일치한다고 주장하지 않는다.

최종 배포 처리 `scripts/vworld_3d_pack.py`의 `texture_pack_version=2`는 원 PNG/JPEG에서 사진 atlas를 최대 1024×1024 이내로 종횡비를 유지해 줄이고 JPEG 품질 88로 저장한다. 재질이 MASK/BLEND이며 실제 투명도가 사용되는 이미지는 PNG를 보존한다. UV와 메시 삼각형은 유지한다. 고해상도 원 사진은 추적 제외 cache에 남으며, 배포 결과는 원본 해상도와 동일하지 않다. 샘플은 원 PNG GLB 316,064 bytes에서 최종 74,780 bytes로 줄었다.

`local_coordinate_version=3`과 `feature_geometry_version=2`는 한 batch의 모든 재질 primitive를 합쳐 투영 삼각형 footprint와 전체 높이 범위를 구한다. 그 뒤 feature 전체에 같은 제외 판정과 수직 이동을 적용한다. 이전 버전에서 마지막 재질 조각만 메타데이터에 남던 오류를 수정했다. 기존 세종 상세 모델의 지면 z=0을 유지하기 위해 각 feature의 평면 중심에서 장면 좌표 사각형 x=[-210,240], y=[-260,168]까지 거리를 구한다. 사각형 안은 feature 최저점을 z=0에 맞추며, 바깥 150m 구간은 smoothstep으로 원 높이에 이어 붙인다. 추가 수직 이동을 `vertical_offset_m`으로 기록하고, 원 높이 범위는 바꾸지 않는다. GLB에 적용값을 기록하여 재실행으로 이동을 중복 적용하지 않는다. 이것은 기존 모델과의 접속을 위한 표현상 보정이지 공식 측량고의 수정이 아니다. 실제 다중 재질 표본의 회귀 결과는 [검증 기록](vworld-3d-batch-regression.json)에 있다.

최종 파이프라인은 `python scripts/vworld_3d_tiles.py --workers 6` 한 프로세스로 다운로드부터 배포용 GLB까지 처리한다. 메모리가 부족한 환경은 workers를 줄인다. KTX2→PNG는 `ktx extract --transcode rgba8 - -`의 표준 입출력으로 메모리 안에서 처리하고, 원 ECEF GLB와 PNG 중간 파일도 메모리로 전달한다. 디스크에는 원 B3DM과 최종 v3 GLB/metadata를 보존한다. 초기 조사 중 생성한 `.vworld-cache/3d-ready`의 원 해상도 GLB는 다시 생성하지 않으며, 현재 이 디렉터리는 선택·진행·완료 메타데이터에 사용한다. 원 고해상도 텍스처는 B3DM에 포함되어 있다. 유효한 v3 결과가 있으면 중간 파일 없이 재개하며, 원본 헤더 길이가 맞지 않으면 다시 수신한다. 출력 파일과 JSON은 임시 파일에 완성한 뒤 원자 교체한다. 남은 디스크가 1GB 미만이면 추가 다운로드를 중단한다.

완성된 JSON과 GLB는 texture pack 2, coordinate 3, feature geometry 2, geometry cleanup 1을 교차 확인한 뒤 최종 장면 및 웹에 사용한다. `complete.json`은 선택한 모든 타일 metadata와 실제 GLB 길이를 대조한 뒤 작성하며, `tiles`는 삼각형이 있는 최종 GLB 수이고 `metadata_tiles`는 제외된 빈 타일까지 포함한다. KTX 도구는 `.vworld-cache/3d-tools/ktx/bin/ktx.exe`가 필요하다. Python 의존성은 `scripts/requirements-vworld.txt`에 기록했다. 독립 `vworld_3d_pack.py`는 이전 단계 파일을 재처리하는 보조 도구로 남아 있다.

기존 상세 세종 모델 보호를 위해 `LT_C_BLDGINFO.10826063` 및 `LT_C_BLDGINFO.10826095`의 평면 영역과 실제 3D feature의 정점 외곽이 1㎡ 초과 겹치는 feature의 삼각형을 제외한다. metadata에는 각 feature의 실제 EPSG:5186 외곽·높이 범위·제외 사유를 남긴다. 공개 CDN 응답이 가능하다는 사실을 별도 개별 데이터 이용허락으로 해석하지 않는다. 실제 수집 수와 실패 수는 완료 manifest로 확인해야 한다.

## 다운로드 및 이용조건 확인

[현행 이용약관](https://www.vworld.kr/v4po_prcint_a001.do)은 2026-10-30 시행본이다. 제14조는 제공되는 원시 3차원 공간정보의 무단 복제·유출을 제한한다. 제19조는 제공 데이터의 무단 저장을 제한하며, 개별 라이선스가 표시된 다운로드 자료에는 그 라이선스를 적용하는 예외를 명시한다. API키 발급과 다운로드 자료의 라이선스는 서로 다른 확인 항목이다. 이는 문서 내용의 기록이며, 개별 결과물의 법적 지위에 대한 판단은 아니다.

[다운로드 카탈로그 API](https://www.vworld.kr/dev/v4dv_catalogguide_s001.do)는 데이터셋 및 파일 메타데이터를 제공하며, 파일 자체를 반환하는 API는 아니다. 명세에 인증키는 필수항목으로 나와 있지 않으며 키 없이 실제 응답을 확인했다.

- 분류: `https://api.vworld.kr/ned/dtmk/getGidList.do?format=json`
- 데이터셋: `/ned/dtmk/getGidDsList.do?format=json&gid_cd=01`
- 리소스 검색: `/ned/dtmk/getDatasetList.do?format=json&ds_nm=검색명&pageNo=1&numOfRows=1000`
- 응답: `data.totalCount`, `data.list`; 각 행에 `ds_nm`, `table_id`, `org_file_nm`, `upd_dt`, `link_url` 등.

확인된 [GIS건물통합정보 다운로드 상세](https://www.vworld.kr/dtmk/dtmk_ntads_s002.do?dsId=20171128DS00010)는 `AL_D010` 파일판을 가리킨다. [수치표고모델 90m 다운로드 상세](https://www.vworld.kr/dtmk/dtmk_ntads_s002.do?dsId=30206)는 국토지리정보원 `DEM90`을 가리킨다. 90m 표고는 세밀한 골목·계단 복원 자료가 아니다. 개별 파일의 최신판, 실제 다운로드 접근, 라이선스 내용은 별도 확인이 필요하다.

## 실제 사용 가능한 보완 지형 — Mapzen Terrain Tiles

VWorld 90m DEM 상세를 추가 확인하니 전국 `한반도.zip` 125MB, EPSG:5179 IMG이며 CC BY-NC-ND(비영리·변경금지)로 안내되어 있었다. 이 파일은 다운로드하거나 메시로 변환하지 않았다.

대신 [AWS 공식 공개자료 등록부](https://registry.opendata.aws/terrain-tiles/)에서 제공 경로와 무인증 접근을 확인한 **Mapzen Terrain Tiles**를 별도 지형 보완자료로 사용한다. VWorld 자료라고 표시하지 않는다. 제공자의 [인코딩 명세](https://github.com/tilezen/joerd/blob/master/docs/formats.md)와 [출처·이용조건](https://github.com/tilezen/joerd/blob/master/docs/attribution.md)을 확인했다. 해당 문서는 전 지구 SRTM을 USGS 배포 공공자료로 설명한다. 다른 지역의 서로 다른 원천자료 라이선스를 이 지역에 일괄 적용하지 않는다.

실제 받은 파일은 공개 S3 `elevation-tiles-prod`의 Terrarium PNG, zoom 12, x=3492–3493, y=1585–1586의 4개 타일, **총 178,042 bytes**다. 종로구 경계 외접사각형에 100m 여유를 더한 범위를 덮는다. PNG 크기 256×256을 검증했고 각 파일의 SHA-256, 공개 URL, 크기를 로컬 `.vworld-cache/terrain/manifest.json`에 기록했다.

`scripts/vworld_terrain.py`는 RGB를 `R*256+G+B/256-32768`로 해독하고 픽셀 중심 기준 쌍선형 보간을 한다. 입력은 EPSG:5186 미터 좌표다. 기존 세종 원점 `(197897, 552531)`의 표고 **42.521392m**를 빼서 상대 높이를 제공한다. 원점의 상대 높이는 0m다. 배열 API는 같은 계산을 벡터화한다. 다운로드 범위 밖의 값이나 비정상 표고는 오류로 처리한다.

이 위치에서 표고 격자 간격은 약 30m이며 현재 정밀측량 자료가 아니다. 지붕·수관·보간 영향이 있을 수 있으므로 계단, 보도 단차, 개별 건물 지면을 실측처럼 주장하지 않는다. 기존 세종 상세 모델과의 접속에는 기준점 외 주변 오차가 남을 수 있다.

표기: **Mapzen Terrain Tiles; SRTM terrain data courtesy of the U.S. Geological Survey.** AWS Terrain Tiles는 2026-11-30에 접근했다.
