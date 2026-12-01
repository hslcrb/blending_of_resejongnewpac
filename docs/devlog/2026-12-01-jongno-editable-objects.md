# 2026-12-01 · 한 타일 안의 건물을 따로 열고 편집하기

[종로 메시 작업](2026-12-01-jongno-vector.md)의 v2 GLB는 타일 내부 _BATCHID를 보존한다. 이 후속 도구는 사이트 렌더나 타일 크기를 바꾸지 않고, 하나의 GLB 안에 있는 여러 피처를 Blender의 별개 선택 가능 객체로 만든다. 피처 ID는 타일 안에서 의미를 가지므로 타일 이름도 객체에 함께 기록한다.

```sh
blender -b --python-exit-code 3 -P scripts/split_jongno_glb_in_blender.py -- INPUT.glb OUTPUT.blend
python3 tests/jongno_feature_split_test.py
```

출력 경로가 이미 있으면 쓰지 않는다. 원본 GLB를 수정하지 않는다. 좌표는 원래 월드 위치에 두고 기존 삼각형·재질·정점색을 복사한다. 혼합 ID 면이 있으면 임의로 한 건물에 넣지 않고 별도 객체에 둔다. 면 수가 다르거나 유효하지 않은 좌표/사진 재질이 나오면 성공 파일을 저장하지 않는다. 결과 옆에 원본 타일·각 피처 ID·면 수를 기록한 JSON을 둔다.

대표 다중 피처 타일 real-B_4_156_353_1f65a29d4f를 Blender 4.3.2에서 열고, 2개 원본 primitive의 4,017면을 39개 개별 객체로 분리했다. 결과 4,017면, 혼합 ID 객체 0개. 이 파일은 편집 도구 검증용이며 실제 39동의 실측 복원 확인은 아니다. 웹 운영 반영이나 GitHub Actions를 하지 않는다.
