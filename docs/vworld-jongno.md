# 종로구 VWorld 메시 작업 — 2026-11-30

기존 `blender_work/20261115-survey/sejong_survey_colonnade_refined.blend`를 Blender 5.2에서 직접 열고 MCP로 추가하는 작업이다. 새 결과는 `blender_work/20261130-vworld-jongno/sejong_jongno_vworld.blend`에 저장한다. `open-jongno-vworld.cmd`로 다시 열 수 있다. 기존 회관 원본은 덮어쓰지 않는다.

## 현재 결과

공식 VWorld LoD4 3D Tiles의 형상·UV·사진 텍스처를 변환했다. 경계와 교차한 메타데이터 4,656개 중 보호 영역과 경계 밖 형상을 제외한 결과가 비어 있는 47개를 빼고, 실제 모델 4,609개(946,812,928바이트, 삼각형 2,589,128개)를 게시했다. 최종 재검사 오류는 0개다. 이는 타일 수이며 고유 건물 수가 아니다. 실제 원본 경로는 `https://cdn.vworld.kr/TDServer/services/map4/TG9ENA.json`이다.

다중 재질 primitive의 같은 건물 batch는 범위와 footprint를 먼저 합친 후 한 번만 높이를 보정한다. 완료본은 좌표 버전 3·feature geometry 버전 2·texture pack 버전 2다. 이전 손상된 v2 라이브러리는 사용하지 않으며 Git에서도 제외한다. 사진은 최대 1024 크기 JPEG 또는 투명 PNG로 압축하고 Blender 라이브러리에 내장한다.

실제 모델 바닥의 기준점 25,046개로 지면 정합을 적용했다. 가까운 지면은 모델 바닥에 맞추고, 멀어진 산지는 DEM으로 이어진다. 기존 압출 건물 중 실제 형상으로 덮이는 31,305개는 원경 대체 메시로 유지하고, 덮이지 않는 4,321개도 남겼다. 경계 밖에 가상의 평원을 만들지 않고 하늘 돔과 경계 안개로 연결한다. GIS 청크 1,514개와 실제 타일을 합친 웹 manifest는 6,123개다.

Blender는 모든 메시를 보존하면서 근거리 사진 타일을 제한해 표시한다. `open-jongno-vworld.cmd`는 MCP와 시점 이동에 따른 표시 갱신을 함께 시작한다. 웹은 데스크톱 최대 150개, 모바일 60개(저메모리 기기 48개)의 사진 타일을 거리별로 불러오고 대체 건물의 가시성을 갱신한다. 종로구 모든 사물의 실측 복원이라는 의미는 아니다.

동적 Next.js 전체 화면 장면과 배포 명령은 [README](../README.md), 실패와 복구를 포함한 시간 순 개발 과정은 [오늘 개발기](devlog/2026-11-30.md)에 있다.

운영 결과는 [데스크톱 캡처](vworld-jongno-production-desktop.png), [모바일 캡처](vworld-jongno-production-mobile.png), [최종 검증 기록](vworld-release-verification.json)에서 확인한다. 운영 브라우저 검사는 두 화면 모두 통과했으나 전체 기본 GIS 다운로드는 최초 120초 제한을 넘겼으며, 최종 검사는 최대 240초를 허용했다. 화면은 점진적으로 표시된다.

## 실제 수집 범위

종로구 코드 `11110`의 VWorld 행정경계를 기준으로 1km 격자 40개를 질의했다. 선택한 7개 레이어에 411회 요청했으며, 각 격자의 모든 페이지와 반환 건수를 검증하고 feature ID 중복을 제거했다. 경계와 교차하는 객체만 포함하고 메시를 구 경계에서 자른다.

| 레이어 | 경계와 교차하는 고유 객체 |
| --- | ---: |
| 건축물정보 | 35,629 |
| 도로중심선 | 16,527 |
| 하천망 | 2 |
| 계획 공간시설 | 215 |
| 도시자연공원구역 | 202 |
| 산림입지도 | 677 |
| 연속지적도 | 49,188 |

`vworld-jongno-coverage.json`에 각 구역의 기대 건수·실제 건수·페이지 수를 남긴다. 이는 이 시점의 선택 API 레이어 전체 수집이며, 모든 현존 사물의 완전한 실측 복원을 뜻하지 않는다.

## 2D GIS 기반 형상과 정확도

- 건물 Polygon/MultiPolygon과 중정 구멍을 보존한다. `height`가 있으면 사용하고, 없으면 지상층수 × 3.2m, 둘 다 없으면 6.4m 임시 높이를 사용한다. 원본 높이·추정 높이의 건수는 `vworld-jongno-geometry.json`에 기록한다. 실제 지붕과 외벽·실내 세부 자료는 아니다.
- 도로 중심선을 `rvwd` 폭으로 면화한다. 폭 결측은 차로수 × 3.2m 또는 최소 3.5m로 추정한다. 구획선·교량 입체교차·신호등을 포함한 실측 도로 모델은 아니다.
- 계획 공간시설·자연공원·산림토양 구역은 각각 별도 메시 컬렉션이다. 실제 식생이나 개별 가로수 위치를 보증하지 않는다. 필지는 토지 경계이며 현재 피복을 뜻하지 않는다.
- 표고는 VWorld가 아닌 **Mapzen Terrain Tiles / USGS SRTM** 보완자료다. z12 Terrarium 타일 4개(178,042 bytes)를 보간한다. 약 30m급 원자료로 계단·옹벽을 재현할 수 없다. [출처·이용조건](https://github.com/tilezen/joerd/blob/master/docs/attribution.md)을 따른다.
- 좌표는 EPSG:5186의 E,N을 `X=N−552531`, `Y=197897−E`, `Z=상대높이`로 변환한다. 세종 기준 표고를 0m로 두고 기존 광장 영역은 평탄하게 유지하며 바깥 150m에 걸쳐 지형으로 이어 붙인다. 이는 기존 사진 모형과의 시각적 정합이며 측량 정합이 아니다.
- 기존 세종문화회관에 해당하는 VWorld 건물 2건은 가려진 비교용 메시 컬렉션에 남긴다. 기존 상세 모형과 두 매스를 동시에 겹쳐 표시하지 않는다.

## 비밀값과 재실행

키는 `scripts/set_vworld_env.ps1`의 Windows 암호 입력 창에서만 입력한다. 창은 로컬 `.env`에 직접 저장하며 키를 대화·명령행 인수·로그로 반환하지 않는다. 등록 도메인은 `https://live.renewsejongpac.rhee.life/`이다. `.env`와 `.env.*`, `.vworld-cache/`는 Git 제외, 값이 없는 `.env.example`은 Git 추적 대상이다. `VITE_`·`NEXT_PUBLIC_` 접두사나 웹 소스에는 키를 넣지 않는다. Next/OpenNext 빌드와 배포에는 환경격리·산출물 검사를 수행하는 npm 래퍼 명령을 사용한다.

```powershell
python -m pip install -r scripts/requirements-vworld.txt
powershell -STA -File scripts/set_vworld_env.ps1
python scripts/collect_vworld_jongno.py
python scripts/vworld_terrain.py
python scripts/prepare_vworld_meshes.py
```

마지막 단계는 열린 Blender의 MCP에서 `scripts/import_vworld_jongno.py`를 모듈로 로드해 `import_all(repo_root)`를 호출한다. 입력 키나 HTTP 통신은 Blender로 전달하지 않고 준비된 메시 파일만 읽는다. 기존 결과 파일 또는 같은 컬렉션이 있으면 덮어쓰기를 거부한다. 수집기는 완료된 타일 캐시를 재사용하므로 새 시점의 자료가 필요하면 별도 작업 디렉터리를 사용하거나 해당 캐시를 명시적으로 갱신해야 한다.

API 응답은 실제 feature만 저장하며 요청 URL이 반사될 수 있는 응답 wrapper는 버린다. 오류는 안전한 상태 코드로 치환한다. 상세 명세·출처는 [API 확인 기록](vworld-api-research.md)에 있다. 첫 GIS 단계 뒤 사용자가 커밋·푸시와 운영 사이트 전환을 요청해 현재 작업 범위에 포함했으며, 준비와 실제 완료를 구분해 기록한다.

## 첫 GIS 단계의 Blender 검증 결과

MCP를 통해 212개 배치 메시, 정점 1,558,530개, 면 1,563,564개를 새 파일에 저장했다. 건물 35,628건이 메시로 남으며 그중 회관과 중복되는 2건은 비교용으로 숨긴다. 원본 면적이 약 3.88×10⁻¹⁰㎡인 건물 레코드 1건은 유효 면적 임계값 미만으로 제외했다. Blender float32 변환에서 면적 0으로 붕괴한 필지 삼각형 6개를 제거했으며, 이후 0면적 면은 0개다.

계획시설·자연공원·산림토양·필지 면은 메시로 보존하되 기본 표시에서 숨긴다. 서로 다른 삼각분할로 같은 지표면을 겹쳐 표시하면 시각적 간섭이 생기기 때문이다. Blender Outliner의 `VWorld_Jongno` 하위 컬렉션에서 각각 켜서 검토할 수 있다. 개요와 회관 주변 카메라를 제공하며 Workbench 엔진으로 빠르게 확인한다. `scripts/finish_vworld_jongno.py`의 `finish(root)`가 표시 설정·미리보기·저장을 재현한다.

원본 `.blend`의 Git blob hash는 HEAD와 같음을 확인했다. 새 기능 오프라인 테스트 18개 통과. 전체 Python 검사 49개 중 46개 통과, 기존 `national_buildings_test` 3개는 이 환경의 `osgeo` 미설치로 오류가 발생했다. Git 추적 여부와 487개 소스·문서 파일을 비밀값 원문을 출력하지 않고 검사했고, 키 노출은 발견되지 않았다.

아래 이미지는 실제 텍스처 전량 적용 이전의 GIS 메시 작업본이다.

![종로구 메시 개요](vworld-jongno-overview.png)

![세종문화회관 주변](vworld-jongno-sejong-context.png)
