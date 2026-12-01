# EndfieldSim

명일방주 엔드필드 4인 편성 시뮬레이터의 기초데이터입니다. 게임 1.7의 클라이언트 표와 액션 파일을 한국어·영어로 연결했습니다.

## 데이터 읽기

첫 진입점은 [데이터 목록](data/manifest.json)과 [오퍼레이터별 수록 범위](data/coverage.json)입니다. 사전의 키는 클라이언트 ID입니다. 관리자 성별은 서로 다른 두 ID로 보관하며 공용 기술 소유자 ID는 각 레코드의 `skillAndActionOwners`에 명시합니다.

| 파일 | 내용 |
|---|---|
| `data/operators.json`, `data/operators/<id>.json` | 한국어·영어 이름, 속성, 직업, 주·보조 능력, 레벨·승진별 원시 능력치, 잠재·성장 데이터, 위키의 스킬별 레벨 계수와 재능 설명 |
| `data/skills/<id>.json` | 클라이언트 스킬 ID별 레벨, 블랙보드(스킬 설명이나 액션이 참조하는 수치), 비용·쿨타임 등 원본 패치 필드 |
| `data/actions/<id>.json` | 기본 공격·강력한 일격·배틀·연계·궁극기·파생 행동의 시작·끝 프레임, 입력 허용, 자원 변화, 소환·투사체·피해·버프 이벤트 |
| `data/potential-and-talent-effects.json`, `data/attributes.json` | 잠재·재능의 조건 및 연결 효과, 능력치 코드·표시 정의, 승진별 레벨 상한, 주·보조 능력치의 공격력 환산 계수 |
| `data/weapons.json`, `data/weapon-growth.json`, `data/weapon-skills.json` | 무기 ID, 종류, 스토리 무기 여부, 레벨별 공격력, 돌파·잠재에 따른 스킬 레벨 범위, 무기 스킬별 설명·수치 |
| `data/essences.json` | 기질 옵션 ID, 유형, 프리셋·옵션 레벨, 식각 단계 자료. 무기의 `essenceTermIds`와 `weaponSkillList`를 함께 참조 |
| `data/gear.json`, `data/gear-sets.json`, `data/set-skills.json` | 부위, 착용 레벨, 정밀 단조 단계별 능력치, 세트 구성품·발동 개수·효과 |
| `data/equipment-effects.json`, `data/buffs/index.json`, `data/buffs/<group>.json` | 무기·세트 패시브의 발동 조건과 버프에 전달하는 값, 오퍼레이터·장비가 참조하는 버프의 지속 시간·중첩·능력치 변경 규칙 |

### 값의 해석

- 클라이언트의 스킬 레벨 하나는 `common` 위에 선택한 `ranks` 행을 겹쳐 복원합니다. 레벨은 행의 `level`로 선택합니다. 블랙보드 값은 원본 단위를 유지합니다. 피해 배율과 지속 시간·SP를 구별해야 합니다. 보조 표인 `reference.skills[].stats[]`의 `is_percent: true` 값은 0.8이 80%인 비율입니다.
- 정적 능력치는 레벨과 승진 단계를 함께 조회합니다. 기질 옵션은 해당 무기에서 일치하는 스킬의 유효 레벨에 영향을 줍니다. 기질의 수치를 별도의 공격력 보너스로 한 번 더 더하면 중복됩니다. 장비의 `displayAttrModifiers`는 표시용이고 `equipAttrModifiers`는 실제 수치 배열입니다.
- 무기별 기질 옵션은 스킬 슬롯 순서대로 저장합니다. 조합표에 없는 2옵션 무기는 각 스킬의 태그로 복원하며, 출처는 `essenceTermSource`에서 확인할 수 있습니다.
- 장비 효과는 스킬 ID로 조회한 뒤 버프 ID를 인덱스에서 찾아 연결합니다. 버프 인덱스에는 원본이 ID를 직접 지정한 경우를 수록합니다. 간접 참조와 발동 대상은 전투 중 상태를 사용하며, 원본 파일을 찾지 못한 ID는 `coverage.json`에 표시합니다.
- 클라이언트 프레임의 기준은 초당 30프레임입니다. `events[].startFrame`은 원본 세그먼트의 기준 프레임입니다. `path`는 해당 세그먼트의 실행 경로이고 `conditionalOrNested`는 분기·콜백·실행 조건 안쪽 여부입니다. 투사체 발사와 설치물 생성 시점에서 실제 명중까지는 추가 시간이 생길 수 있습니다. 이벤트 배열을 그대로 모든 타격의 목록으로 합산하면 안 됩니다.
- `timingProfile`에는 커뮤니티가 재구성한 초 단위 평타 체인, 강력한 일격, 행동 가능 시점과 명시된 경우 타격 배열이 있습니다. `timingProfile.uncertain`과 `coverage.json`의 누락 기록을 확인하세요. 빈 목록·null은 수치 0을 뜻하지 않습니다.
- 효과 적용과 사이클 재생은 후속 전투 엔진의 역할입니다. 현재 데이터로는 스킬이 가진 조건·배율·프레임을 조회할 수 있습니다. 실제 보스전 DPS의 검증 여부와 데이터 검증 여부는 별개입니다.

## 재생성 및 검증

Git과 Python 3.10 이상에서 저장소 루트에서 실행합니다.

```sh
python tools/build.py
python tools/verify.py
```

최초 빌드는 고정한 두 원본 커밋에서 필요한 파일을 내려받습니다. 출력 버전·개수·SHA-256은 `data/manifest.json`에 기록합니다. GitHub Actions도 생성 후 참조·타격 순서·9레벨 표본을 검사하고 통과한 결과를 반영합니다. 원본 및 파생 데이터의 출처는 [DATA-NOTICE.md](DATA-NOTICE.md)에 있습니다.
