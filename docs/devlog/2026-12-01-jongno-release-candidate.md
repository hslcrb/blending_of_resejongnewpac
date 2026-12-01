# 2026-12-01 · 종로 벡터 메시 통합 배포 후보

## 대상과 구성
분리해서 검토한 변환, Blender 객체 편집, 바이너리 커버리지 감사, 평면 정점색, 수신 무결성, 보행 및 충돌 최적화를 한 후보로 통합했다. 해당 검토는 [#6](https://github.com/hslcrb/blending_of_resejongnewpac/pull/6), [#7](https://github.com/hslcrb/blending_of_resejongnewpac/pull/7), [#8](https://github.com/hslcrb/blending_of_resejongnewpac/pull/8), [#9](https://github.com/hslcrb/blending_of_resejongnewpac/pull/9), [#10](https://github.com/hslcrb/blending_of_resejongnewpac/pull/10), [#11](https://github.com/hslcrb/blending_of_resejongnewpac/pull/11), [#12](https://github.com/hslcrb/blending_of_resejongnewpac/pull/12)에 남겼다. 이 브랜치는 기본 브랜치로 병합하거나 운영 Worker를 수정하지 않는다.

## 준비 단계와 재현
기존 snapshot 대조에서 잘못된 원본 또는 손상된 GLB가 발견되면 로컬 Worker 빌드를 시작하지 않는다. 아래 명령은 원본 사진 GLB나 기존 공개 파일을 수정하지 않는다. 검증된 산출물을 사용하는 새 작업 디렉터리에서만 준비한다.

```sh
node scripts/prepare-jongno-vector-release.mjs /path/to/v3-export /path/to/new-work
```

1. 원본·출력 SHA, 4,609 파일·크기·ID를 대조하고 새 경로를 가진 manifest와 벡터를 스테이징한다.
2. `npm run build:worker`로 기존 OpenNext 로컬 명령을 실행한다. 프로젝트의 기존 환경 파일 보호 검사를 유지한다. 처음 직접 Node로 빌드 스크립트를 실행한 것은 npm 환경 식별값이 없어 막혔고, 기존 npm 진입점으로 고쳤다.
3. 패키지에는 확인된 것만 원자적으로 설치한다. 20,000 파일 및 단일 파일 25MiB 제한을 검사한다. 포장 중 중단되면 완전한 같은 상태만 재사용한다.
4. 로컬 Wrangler는 분리된 계정 설정과 `--dry-run` 옵션으로 번들만 만든다. Windows/POSIX와 심볼릭 링크에서 저장소 내부 출력 역시 거부한다. 자동 배포나 GitHub Actions를 추가하지 않는다.

## 근거와 제한
- 내보내기 출력 manifest SHA: `e8d6c29913f8c4cd7b21383b65b7ae24f49c9ba0173a3fe31dacd7f85e86e321`. 4,609 GLB, 25,076 타일 내부 피처. 25,022 실제 변위, 53 평면 정점색, 1 원래 형상 메시. 9,890,423 삼각형과 사진·UV·혼합 ID 0. 타일 ID 중복을 제거한 실제 건물 동수나 실측 깊이가 아니다.
- 전체 Node 235회귀 통과. 지형·도로·벽은 실제 로컬 GLB를 해시검증하여 1,984 지점의 열린 길, 확인된 실제 벽, 제거 후 충돌 해제를 대조했다. Python 도로/지형 별도 회귀에 필요한 Shapely는 이 환경에서 가져오지 못해 그 검사는 실행 완료로 집계하지 않는다.
- 로컬 Next 생산 모드에서 `/`, `/explore/`, `/map/` 200. 1366px/390px 양쪽에서 보행 모드 진입·W 키 입력·자유 시점 복귀를 확인했다. 이 시험은 카메라 이동 거리를 측정하지 않았다. 벡터 요청은 35건/60건, 사진 타일 요청·브라우저 오류 0건이었다. 같은 길이의 잘못된 GLB 하나를 넣은 별도 생산모드 시험은 정확히 1건을 거부했고 나머지 벡터를 계속 표시했다. Chromium 소프트웨어 렌더는 실제 GPU의 프레임 속도를 보장하지 않는다.
- 로컬 Worker 건물 벡터 4,609개, 패키지 스캐너 파일 13,207개, 가장 큰 파일 24,310,064B. Wrangler dry-run은 정상 종료했다.
- 설치 후 manifest와 스테이징의 SHA `9bc6ce6f…`가 같고, 독립 리뷰에서 설치된 4,609 GLB를 출력 manifest의 SHA·크기와 전부 대조했다. 기존 공개 주소는 아직 원본 manifest `b9ed879a…`를 돌려준다. 새 운영 배포 후에만 아래 읽기 전용 검증을 실행하고, 실제 브라우저에서 새 파일과 보행 상태를 추가로 확인한다.

```sh
node scripts/verify-jongno-live-vector-release.mjs \
  https://live.renewsejongpac.rhee.life \
  /path/to/new-work/stage/model/jongno-vworld/manifest.json
```

코드 브랜치 푸시·로컬 패키지·공개 운영 반영은 세 가지 서로 다른 단계다.
