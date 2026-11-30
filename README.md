# 세종문화회관 건축 둘러보기

제공된 사진과 대극장 종단면 도면을 바탕으로 Blender에서 제작한 세종문화회관 모델과 Next.js·React 3D 뷰어입니다. 기존 회관 상세 모델을 유지하면서 종로구의 지형·도로·건물 메시와 VWorld 실제 3D 사진 모델 4,609개를 연결했습니다. 종단면의 전면·후면 기준선 간 거리 112.5m와 객석·무대 지붕 높이를 매스 배치에 참고했습니다. 정면 전체 폭과 도면에 나타나지 않은 세부는 사진의 비례에 따른 추정이며, 부조와 가려진 부분은 해석을 포함합니다. 정밀 실측 모델은 아닙니다.

도면의 지면 기준으로 객석 지붕 +35.060m, 무대 파라펫 +45.045m를 매스에 참고했습니다. 녹청 지붕의 마루 높이 +37.2m와 길이, 정면 전체 폭은 사진과 배치도에 근거한 추정입니다. 변환된 DWG의 일부 객체 이름에 경고가 있어 수치는 원본 도면과 교차 확인이 필요합니다. 112.5m는 기준선 사이의 길이이며 전체 외피 길이와 같다고 단정하지 않습니다.

## 2026-11-05 통합 회관 작업본

당시 통합 작업본은 `blender_work/20261105-unified/sejong_unified_20261105.blend`이며 `open-unified-building.cmd`로 엽니다. 기존 외관 안에 기존 대극장 내부와 로비를 배치하고 실제 벽·개구부·투명 유리문을 구성했습니다. `/explore/`의 직접 걷기로 광장에서 실내로 들어갑니다. 기존 `?theatre=1` 주소도 같은 모형과 카메라를 사용하며, 별도 내부 장면 전환이 없습니다. [개조·검증 기록](docs/20261105-unified-building.md)을 참고하세요.

## 2026-11-25 S씨어터·감사의 정원·광화문

공식 층별도와 현장 사진을 바탕으로 S씨어터의 지상 유리 입구·선큰, 감사의 정원 지상 조형과 프리덤 홀 입구, 월대에서 광장으로 이어지는 광화문 북축을 만들었습니다. 세 장소는 같은 웹 장면의 카메라 버튼으로 돌아볼 수 있습니다. 실제 배치에서 확인한 것과 추정값, Blender와 GLB 경로는 [상세 개발기](docs/20261125-public-axis.ko.md)에 있습니다.

## 2026-11-30 종로구 VWorld 메시

기존 회관 장면에 VWorld의 종로구 건물·도로·수계·공원 관련 구역·산림·필지 메시를 추가하고 실제 건물의 형상·UV·사진 텍스처를 적용했습니다. `open-jongno-vworld.cmd`로 새 Blender 작업본을 엽니다. 실제 수집 건수, 공개 표고자료 보완, 높이 추정과 정확도 범위, 로컬 키 설정은 [작업 기록](docs/vworld-jongno.md)에 있습니다. 키는 `.env`에만 저장하며 값 없는 `.env.example`을 추적합니다.

현재 소스의 `/`, `/explore/`, `/map/`은 화면 전체를 쓰는 동적 Next.js 장면입니다. 기존 소개·목록·버튼 패널을 화면에서 제외하고, 경계 바깥은 하늘과 안개로 이어집니다. 아래의 과거 작업 설명에 나오는 검색·카메라 버튼·내장 높이 통신은 이전 UI의 기록입니다. 실제 VWorld 사진 타일 4,609개와 지형 보정을 적용했고 [운영 사이트](https://live.renewsejongpac.rhee.life/)를 Next.js Worker로 전환했습니다. Blender 파일은 연결 라이브러리 132개와 내장 사진 7,035개를 포함합니다. 메모리를 제한하기 위해 가까운 사진 타일 64개를 표시하며, 화면 이동에 따른 갱신은 `open-jongno-vworld.cmd`로 실행합니다. 오늘의 판단·오류·복구 과정은 [개발기](docs/devlog/2026-11-30.md)에 계속 기록합니다.

## 실행

```sh
npm ci
npm run dev
```

`npm run build`는 Next.js의 `.next` 결과를 만들며 `npm start`로 로컬 실행합니다. Cloudflare용 결과는 OpenNext로 별도 생성합니다.

```sh
npm run build:worker
npm run deploy:worker
```

`build:worker`는 `.open-next/worker.js`와 정적 자산을 만듭니다. `deploy:worker`는 준비된 결과만 배포하며, `npm run deploy`는 두 단계를 순서대로 실행합니다. 두 명령 모두 로컬 `.env*`를 임시 격리하고 자식 프로세스의 `VWORLD_*` 변수를 제거합니다. 빌드 결과와 배포 전 결과에서 비밀값·환경파일·심볼릭 링크가 발견되면 중단하고 환경파일을 복구합니다. 강제 종료로 격리 디렉터리가 남았을 때에는 실행 중인 빌드·배포가 없는 것을 확인한 후 `node scripts/build-cloudflare.mjs --restore-env`로 복구합니다. 값 없는 `.env.example`은 격리하거나 Git에서 제외하지 않습니다.

이전 Blender 작업본은 수목과 서울 하늘을 포함한 `blender_work/20261104-live-sky/blender_work/20261104/sejong_trees_connected_20261104.blend`입니다. 이전 작업본과 `public/model/`의 원본들은 보존했습니다. Windows에서 `open-seoul-sky.cmd`를 실행하면 이 사본과 실시간 하늘이 함께 시작됩니다. 23개 원본에 대응하는 하늘 사본과 실행 방법은 `docs/blender-weather-sky-20261104.md`에 기록했습니다. 웹은 `public/model/streaming-manifest.json`의 기본 외형을 먼저 불러오고, 거리와 화면 크기에 맞춰 정원·실내·주변 상세 GLB를 추가로 받습니다. 반복되는 수목 형상은 공유 버퍼 3개로 재사용합니다. `?environment=legacy`는 이전 단일 모델을 유지합니다.

항공사진을 참고해 별관 지붕의 앞뒤 길이를 본관의 약 50%로 늘리고 뒤 정원에 굽은 화단·벽돌 보행 공간과 수목을 보강했습니다. 이 비례와 위치는 사진에 따른 근사이며 실측값이 아닙니다. `scripts/build_sejong.py`는 이전 모델을 재생성하므로 현재 MCP 수정본을 덮어쓰는 용도로 사용하지 마세요. 부조·화면·현수막과 새 포장·석재 무늬는 직접 제작했으며 사진에서 잘라 쓰지 않았습니다.

사진 원본과 제작 범위는 [제작 브리프](docs/brief.md)에, 답사 149장 검토와 수작업 상세는 [11월 3일 기록](docs/sitevisit-mcp-20261103.md)에 정리했습니다. [항공 비례와 웹 연결](docs/sitevisit-aerial-web-20261103.md), [GLB 검증](docs/sitevisit-review/20261103-glb-verification.md), [웹 공간 로딩](docs/sitevisit-lazy-loading-20261103.md)에 이번 변경의 구현·검증 범위를 기록했습니다. 걷기 모드의 로비와 가려진 실내는 사진으로 완전히 검증된 복원이 아니라 해석을 포함합니다.

## 서울 시각과 기상 관측

기존 하늘 구현은 서울 시각·날짜를 이용한 [NOAA 태양 위치 근사식](https://gml.noaa.gov/grad/solcalc/solareqns.PDF)을 사용한다. 현재 전체 화면 진입점은 건축 형상을 볼 수 있도록 낮 모드로 고정하며 시각·기상 패널은 표시하지 않는다. 기상 자료는 [NOAA 항공기상 API](https://aviationweather.gov/data/api/)의 김포공항(RKSS) 관측이며, 공항과 광화문의 위치가 다르므로 현장 기상과 일치한다고 주장하지 않는다.

`/api/weather`는 기존 관측 처리 함수를 재사용하는 동적 Next.js 서버 경로로 옮겼다. 10분 캐시를 사용하며 Next 개발 서버에서도 실행된다. 이전 Pages 운영 경로의 실제 관측 응답은 2026-11-04에 확인했지만, 새 Worker 운영 응답 검증을 대신하지는 않는다. 과거 프로젝트의 Blender 파일은 `blender_work/20261104-gis-import/sky/README.md`에 기록된 24시간 키프레임과 수동 실행 스크립트를 보존한다.

## 세종·서울·다른 지역 둘러보기

광화문 주변과 서울 전역을 한 장면에서 전환한다. 파빌리온·정원·걷기는 기존 상세 모형을 유지한다. 서울 건물은 GIS 50m 격자 평균이며 개별 건물 형태가 아니다. 돋보기는 선택 위치의 건물 후보와 지번·원본 29개 필드를 보여 준다. 전시천리안은 695,753건의 건물 위치를 투사하며, 겹칠 때에는 일부 요약 레이블과 전체 검색·지역별 목록으로 정보를 확인한다. 좌표 이상치 2건은 서울 범위 밖이다.

지면지도는 OpenStreetMap, 위성지도는 EOX Sentinel-2 cloudless 2016 합성 영상이다. 위성은 10m급으로 오래된 자료이며 현재 항공사진이 아니다. 지도 출처는 화면 안에 표시한다. 문화·집회 건물 후보는 사용자 제공 전국 건물 변경분의 일부이며, 전국 전체 시설이나 현재 운영 여부를 확인한 목록이 아니다. 후보 위치는 건물 폴리곤 내부 대표점이다. 자료·정확도·출처는 `docs/20261104-overview-gis.md`, `docs/national-cultural-changes.md`, `docs/20261104-basemap-tiles.md`에 기록했다.

### 리뉴얼 사이트 내장 경로

`/explore/?embed=1`은 같은 3D 서비스와 전국 후보 목록을 유지하면서 중복 사이트 머리글·소개·바닥글만 숨긴다. 리뉴얼 사이트에서 iframe의 제목과 전체 화면 권한을 제공하고, 직접 열기 링크도 둔다. 사용자 조작·데이터 요청은 이 서비스의 원본 URL을 사용한다.

내장 모드에서는 `sejong3d:height` 버전 1 메시지로 콘텐츠 높이를 리뉴얼 운영 출처에 알린다. 부모는 메시지 출처·발신 프레임·정수 높이 범위를 검증한다. 개발용 로컬 출처도 별도 허용하며 사용자 데이터는 전송하지 않는다.

## Cloudflare 배포 전환 상태

운영 주소 `live.renewsejongpac.rhee.life/*`는 Cloudflare zone의 Worker route로 `sejong-jongno-next`에 연결돼 있다. `wrangler.jsonc`와 `open-next.config.ts`로 동적 Next.js를 빌드·배포한다. 2026-11-30 배포 버전은 `31e89b37-9c10-4bb4-9a58-feeb26a48f83`이며 산출물 11,516개의 비밀값 검사를 통과했다. 기존 Pages Git 자동 배포는 껐고 DNS와 Pages 주소의 Access 설정은 유지했다. 운영 호스트에는 별도 Access 애플리케이션이 등록돼 있지 않음을 최종 조회로 확인했다. Worker route는 Cloudflare API에서 관리하며 이 설정 파일에는 중복 선언하지 않는다. OAuth 배포에는 `workers:write`와 `workers_scripts:write`가 필요하다.

Workers Builds용 전용 토큰을 만드는 권한을 현재 연결에서 확보하지 못해 새 자동 빌드 트리거는 구성하지 않았다. 이번 경로는 로컬 Wrangler OAuth를 통한 명시적 배포다. Git 푸시와 Worker 배포는 별도 작업이며, `main` 푸시만으로 새 Next.js Worker가 갱신된다고 가정하면 안 된다. 기존 Pages의 빌드 설정도 Next.js 배포를 대신하지 않는다.


## 2026-11-15 답사 사진 기반 주야간 조명

149장 재검토 기록, 실제 회랑 렌즈에 대응하는 49개 조명, 주간/야간 Blender 장면은 [검증 기록](docs/survey-20261115/README.md)을 참고하세요. 새 파일은 `blender_work/20261115-survey/sejong_survey_day_night.blend`이며 기존 20261105 통합 원본은 보존됩니다. 웹은 자동·낮·밤 전환과 최대8개 근접 조명을 지원합니다. 전체 형상의 실측 재현 완료를 의미하지 않습니다.

사진092·095의 회랑 기둥 단면과 짙은 천장 패널을 추가 보정한 최신 파일은 `blender_work/20261115-survey/sejong_survey_colonnade_refined.blend`입니다. [전후 렌더·변경 근거](docs/survey-20261115/COLONNADE-GEOMETRY.md)를 확인하세요.
