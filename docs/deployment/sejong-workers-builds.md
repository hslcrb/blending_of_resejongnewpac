# 세종문화회관 · Cloudflare Workers Builds 운영 절차

배포 대상은 기존 Worker `sejong-jongno-next`와 기존 운영 경로 `live.renewsejongpac.rhee.life/*`다. 이 절차는 기존 Access, 라우팅, 도메인 및 런타임 바인딩을 바꾸지 않는다. GitHub Actions를 필요로 하지 않는다.

## 초기 연결값

| 항목 | 값 |
| --- | --- |
| GitHub | `hslcrb/blending_of_resejongnewpac` |
| Production branch | `main` |
| Preview builds | 끔 |
| Root directory | `/` |
| Build command | `npm run build:worker` |
| Deploy command | `npm run deploy:worker` |
| 배포 인증 | 이 Worker용 전용 Workers Builds 토큰. 다른 프로젝트 토큰 재사용 금지 |

Workers Builds에서 설치되는 종속성은 커밋된 `package-lock.json`을 기준으로 한다. 배포 스크립트는 사전에 만들어진 OpenNext 산출물만 사용하며, 빌드와 배포 각각에 대해 환경 파일 격리·산출물 검사 제한을 그대로 적용한다. 로컬 VWorld 캐시나 비밀 파일을 자동 빌드에 넣지 않는다. 종로구 전체 Blender 변환 결과는 재현 가능한 별도 배치로 저장되며 웹 정적 자산 경로로 옮기지 않는다.

## 연결 이후 검증

1. Cloudflare에서 새 push 이전의 production Worker 버전, route, Access 상태를 기록한다.
2. Workers Builds를 연결하고 production branch가 `main`, previews가 꺼져 있는지 다시 읽는다.
3. 실제 main push 이후 Cloudflare build 이력의 커밋 SHA·branch·trigger 원인과 성공 상태를 확인한다. 수동 업로드가 성공해도 자동 배포 검증으로 보지 않는다.
4. Workers Deployments에서 새 버전이 production 트래픽 100%를 받는지, 동일한 route와 자산 바인딩이 보존됐는지 확인한다.
5. 기존 인증 방식을 그대로 적용해 `/`, `/explore/`, `/map/`, 모델 manifest 및 적어도 한 개의 GLB를 확인한다. 가능하면 운영 브라우저에서 보행 전환을 관측한다. 공개 경로에서 벽을 만났다면 성공이나 장애를 추정하지 않는다.
6. 장애가 나타나면 build 단계와 트래픽 반영 단계를 분리해 먼저 기록한다. 롤백은 마지막으로 검증된 Worker 버전 기준으로 수행한다.

정식 안내: [Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/), [브랜치 제어](https://developers.cloudflare.com/workers/ci-cd/builds/build-branches/), [설정](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/).
