# 팀플 회의 관리

팀플 회의를 잡을 때 단톡방에 흩어진 답변을 일일이 비교하는 불편을 줄이는 웹앱이다. 회의마다 팀원별 가능 시간을 따로 관리하고, 전원이 모일 수 있는 30분 시간대를 찾아준다. 전원 참석이 어려우면 가장 많은 인원이 모일 수 있는 시간대와 참석이 어려운 팀원을 보여준다.

## 사용 기술

- **HTML·CSS**로 팀원 입력 화면, 주간 시간표, 결과 화면을 구성했다.
- **JavaScript**로 회의별 팀원과 가능 시간을 관리하고, 시간대별 참석 인원을 집계한다.
- **브라우저 로컬 저장소(localStorage)**가 허용된 환경에서는 회의별 데이터를 현재 브라우저에 저장한다.
- **Workflow** 방식으로 회의 선택, 팀원 등록, 가능 시간 입력, 집계, 결과 표시가 정해진 순서대로 진행된다.

## 실행 방법

1. 로컬 시연은 `index.html`을 브라우저에서 연다. 로그인으로 보호되는 호스팅 모드는 아래 Docker 절차를 따른다.
2. **회의 목록**에서 회의 이름을 입력하고 **회의 만들기**를 누르거나, 기존 회의 카드를 눌러 연다.
3. 회의에 팀원 이름을 추가한 뒤, 입력할 팀원을 선택한다. 주간 시간표를 스크롤해 월요일부터 금요일까지 09:00~22:00 사이에 가능한 칸을 선택한다. 각 칸은 시작 시간부터 30분을 나타낸다. 팀 대표가 단톡방에서 받은 답변을 모아 입력할 수 있다.
4. **전체 가능 시간**에서 시간대별 참석 가능 인원을 확인한다. 시간대 칸을 선택하면 참석 가능한 팀원의 이름을 볼 수 있다. **회의 시간 찾기**를 누르면 후보 시간대가 표시된다. 이후 가능 시간을 바꾸면 후보도 다시 계산된다.

한 칸은 클릭해서 선택하거나 해제한다. 마우스로 빈 칸에서 시작해 다른 칸까지 드래그하면 두 칸 사이에 포함된 요일과 시간 범위를 한 번에 선택한다. 이미 선택한 칸에서 드래그를 시작하면 해당 범위를 한 번에 해제한다. 터치 화면에서는 칸을 탭하고 시간표를 손가락으로 스크롤할 수 있다.

상세 화면의 **회의 목록** 버튼을 누르면 다른 회의로 이동할 수 있다. **이름 변경**으로 회의 이름을 바꿀 수 있고, **회의 삭제**는 확인을 거쳐 진행된다. 브라우저가 로컬 저장을 허용하면 새로고침 후에도 같은 브라우저에서 회의별 데이터를 다시 열 수 있다. 기존 회의를 열면 해당 회의의 저장된 일정으로 후보를 계산한다.

## Docker로 실행

Docker와 Compose가 설치된 환경에서 프로젝트 폴더를 연다. 다른 환경에서 로그인 정보를 처음 준비할 때는 Node.js 24와 PowerShell 7로 아래 명령을 실행한다. 생성된 `private/auth.json`에는 아이디와 비밀번호 검증용 해시가 저장된다. 비밀번호를 변경하려면 `set-auth.mjs`에 `--replace`를 추가하고 아래 실행 명령을 다시 적용한다.

```powershell
$meetingUsername = Read-Host '로그인 아이디'
$meetingPassword = Read-Host '로그인 비밀번호' -AsSecureString
try {
    @{
        username = $meetingUsername
        password = [Net.NetworkCredential]::new('', $meetingPassword).Password
    } | ConvertTo-Json -Compress | node ./scripts/set-auth.mjs
} finally {
    $meetingPassword.Dispose()
    Remove-Variable meetingUsername, meetingPassword
}
```

```text
docker compose up -d --build
```

[로컬 로그인 화면](http://127.0.0.1:8780)에서 접속할 수 있다. 실행 중 비밀번호를 변경했다면 `docker compose up -d --force-recreate app`으로 새 시크릿 파일을 마운트한다. 호스트 포트를 변경하려면 `MEETING_PORT` 환경 변수를 사용한다.

## Cloudflare로 접속

### 임시 공개 주소

```text
docker compose --profile quick up -d --build
docker compose logs tunnel-quick
```

로그에 나타난 `https://…trycloudflare.com` 주소에서 로그인한다. 임시 주소는 터널이 실행 중일 때 유효하며, 터널을 새로 시작하면 주소가 바뀔 수 있다. [Cloudflare Quick Tunnels 문서](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)

### 고정 도메인

Cloudflare에 연결한 도메인이 있다면 대시보드의 **Networking → Tunnels**에서 원격 관리 터널을 만든다. 공개 호스트 이름의 서비스 유형은 **HTTP**, 대상은 `app:8080`으로 설정한다. 터널 토큰을 `private/cloudflare-token.txt`에 한 줄로 저장한다. `private/`은 Git과 Docker 이미지에서 제외한다. [Cloudflare Tunnel 설정 문서](https://developers.cloudflare.com/tunnel/get-started/)

```text
docker compose -f compose.yaml -f compose.cloudflare.yaml up -d --build
```

공개 주소를 사용하려면 Docker 앱과 터널 컨테이너를 실행 상태로 유지한다. 회의 데이터는 접속 주소별로 각 브라우저에 저장되므로, 로컬 파일과 공개 주소에서 처음 열리는 회의 목록은 각각 별개다.

## 시스템 처리 흐름도

![회의 선택 또는 생성부터 전원 참석 시간, 최다 참석 후보, 참석 가능 시간 없음으로 이어지는 Workflow](docs/workflow.svg)

열어 둔 회의에서 각 시간대를 체크한 팀원 수를 센다. 전원이 체크한 칸이 있으면 해당 칸을 모두 보여준다. 전원 참석이 가능한 칸이 없으면 참석 인원이 가장 많은 칸을 모두 보여주고, 각 후보에 참석이 어려운 팀원의 이름을 표시한다.

## 실행 화면과 시연

회의 목록은 회의 이름별로 카드를 보여준다. 아래와 같이 저장된 회의를 선택하거나, 이름을 입력해 새 회의를 만들 수 있다.

![저장된 회의 카드와 회의 만들기가 표시된 회의 목록](docs/demo-meetings.png)

**예시 회의 만들기**를 누르면 민지, 서준, 지우, 현우의 가능 시간이 입력된 예시 회의가 추가된다. 상세 화면의 시간표가 저녁 시간대로 이동하고, 결과에서 ‘목요일 18:30~19:00’에 네 명 모두 참석 가능한 것을 확인할 수 있다.

![목요일 18시 30분에 팀원 4명 모두 참석 가능한 화면](docs/demo-full.png)

현우를 선택하고 목요일 18:30 칸을 해제한다. 같은 시간대가 3/4명 참석 가능 후보로 바로 바뀌고 현우가 참석하기 어렵다고 표시된다.

![목요일 18시 30분에 팀원 4명 중 3명 참석 가능하고 현우는 참석이 어려운 화면](docs/demo-partial.png)

별도로 팀원을 등록하고 가능 시간을 하나도 체크하지 않은 경우에는 참석 가능한 시간대가 없다는 결과를 확인할 수 있다.

## 페이지별 Figma 디자인

| 화면 | 웹앱에서 보는 방법 | Figma |
| --- | --- | --- |
| 회의 목록 | 첫 화면을 열거나 `#meetings`로 이동한다. | [회의 목록 디자인](https://www.figma.com/design/DukKq03h8UyjQXiytr2HjS?node-id=5-314) |
| 회의 상세 · 전체 가능 시간 | 회의 카드를 열고 `#meeting/<회의 ID>`에서 **전체 가능 시간**을 본다. | [전체 가능 시간 디자인](https://www.figma.com/design/DukKq03h8UyjQXiytr2HjS?node-id=5-371) |
| 회의 상세 · 팀원별 가능 시간 | 같은 상세 화면에서 팀원 이름을 선택해 해당 팀원의 시간표를 편집한다. | [팀원별 가능 시간 디자인](https://www.figma.com/design/DukKq03h8UyjQXiytr2HjS?node-id=5-587) |

세 화면의 시각 스타일은 Olga의 Positivus 디자인을 참고했다. [Positivus Landing Page Design](https://www.figma.com/community/file/1230604708032389430/positivus-landing-page-design)

캘린더 아이콘은 Figma 시안에서 사용한 Simple Design System의 Calendar 요소를 SVG로 저장해 사용했다.

## 파일 구성

| 파일 | 역할 |
| --- | --- |
| `index.html` | 회의 목록, 시간표, 결과 화면 |
| `login.html`, `login.css` | 호스팅 접속 시 보이는 로그인 폼 |
| `server.mjs` | 로그인 검증, 세션, 앱 파일 제공 |
| `scripts/set-auth.mjs` | 브라우저 로그인 계정의 검증용 파일 생성 |
| `styles.css` | 화면 스타일과 반응형 레이아웃 |
| `app.js` | 회의 목록과 상세 화면, 시간표 입력과 결과 갱신 |
| `meeting-store.js` | 회의별 브라우저 저장 및 불러오기 |
| `scheduler.js` | 시간대별 인원 집계와 후보 판정 |
| `assets/calendar.svg` | 회의 목록과 상단 메뉴의 캘린더 아이콘 |
| `Dockerfile`, `compose.yaml`, `compose.cloudflare.yaml` | 컨테이너 실행과 Cloudflare 터널 구성 |
| `docs/` | 시스템 처리 흐름도와 시연 스크린샷 |

## AI 도구 활용

OpenAI의 ChatGPT(Codex)를 활용해 화면과 집계 로직을 구현하고, 확인할 테스트 사례와 문서를 정리했다.
