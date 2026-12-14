# 도구와 공식 문서

이 저장소가 설치하는 도구와 그 관계, 도구마다 공식 문서 링크와 설치 방법을 고른 이유를 적는다. 자동 설치 명령은 Brewfile과 `scripts/`에서 관리한다.

## 전체 구조

화살표 A → B는 B가 A를 쓴다는 뜻이다. 색은 설치 방법이다. 모든 기기에 같은 것을 설치한다.

```mermaid
flowchart LR
  subgraph sgLegend["설치 방법"]
    direction TB
    LG1["Homebrew"]:::brew
    LG2["공식 스크립트"]:::script
    LG3["다른 도구가 설치"]:::bundled
  end

  subgraph sgBase["기반"]
    CLT["Xcode 명령줄 도구<br/>git 포함"]
    BREW["Homebrew"]
  end
  CLT --> BREW

  subgraph sgGit["Git · 원격 접속"]
    GH["gh"]
    GL["gitleaks"]
    TSAPP["Tailscale 앱"]
  end
  CLT --> GIT["git push · pull"]
  GH -->|로그인| GIT
  GL --> HOOK["이 저장소 커밋 검사"]

  subgraph sgNode["Node"]
    FNM["fnm"]
    NODE["Node 24"]
    NPM["npm · npx"]
    PNPM["pnpm"]
    VERCEL["Vercel CLI"]
  end
  FNM --> NODE
  NODE --> NPM
  PNPM --> PP["pnpm 프로젝트"]
  PNPM -->|전역 설치| VERCEL
  NODE --> VERCEL
  NPM --> NP["npm 프로젝트 · npx로 실행하는 MCP"]

  subgraph sgDocker["컨테이너"]
    COLIMA["colima"]
    VM["Linux VM<br/>Docker 엔진"]
    DOCKER["docker 명령어"]
  end
  COLIMA --> VM
  VM --> DOCKER

  subgraph sgAgents["에이전트"]
    CC["Claude Code"]
    CLAUDEAPP["Claude 앱"]
    CHATGPT["ChatGPT 앱<br/>= Codex 앱"]
    CODEX["Codex CLI<br/>터미널용"]
    OPENCODE["OpenCode<br/>OpenRouter 모델"]
    PI["Pi<br/>OpenRouter DeepSeek"]
    AGY["Antigravity CLI (agy)<br/>Gemini 모델·Opus"]
    PASEO["Paseo<br/>앱 · CLI · 스킬"]
  end
  CHATGPT -->|브라우저 · 컴퓨터 사용 도구| CODEX
  CC --> PASEO
  CODEX --> PASEO
  OPENCODE --> PASEO
  PNPM -->|전역 설치| PI
  PI --> PASEO
  AGY --> PASEO

  subgraph sgBrowser["브라우저"]
    CHROME["Google Chrome<br/>개인, 요청 시"]
    CHROMEBETA["Chrome Beta<br/>에이전트 전용"]
    UV["uv"]
    BU["Browser Use CLI<br/>· 공식 스킬"]
  end
  UV -->|도구 설치| BU
  CHROMEBETA -->|기본 연결| BU
  CHROME -.->|사용자 승인| BU
  BU --> CC
  BU --> CODEX

  subgraph sgTunnel["터널"]
    CF["cloudflared<br/>Cloudflare Tunnel"]
  end
  LOCAL["로컬 서버"] -->|외부 주소로 공개| CF

  classDef brew fill:#fff4d6,stroke:#d97706,color:#000
  classDef script fill:#dbeafe,stroke:#2563eb,color:#000
  classDef bundled fill:#dcfce7,stroke:#16a34a,color:#000
  classDef use fill:#ffffff,stroke:#d1d5db,color:#333

  class BREW,CC,CODEX,OPENCODE,PNPM script
  class CLT,NODE,NPM,VM,VERCEL,PI,BU bundled
  class FNM,COLIMA,DOCKER,CLAUDEAPP,CHATGPT,PASEO,AGY,CF,GH,GL,TSAPP,CHROME,CHROMEBETA,UV brew
  class PP,NP,GIT,HOOK,LOCAL use
```

## 설치 방법을 고르는 기준

1. **공식 문서에 있는 방법만 쓴다.** 비공식 경로로 설치한 것은 중복되거나 흔적이 남기 쉽다.
2. 그중 **스스로 업데이트되는 방법을 우선한다.** Claude Code, Codex CLI가 여기에 해당한다(공식 설치 스크립트). 자체 업데이트가 늦거나 돌지 않을 때가 있어 자동 갱신이 하루에 한 번 공식 업데이트 명령도 실행한다.
3. 업데이트 방식에 차이가 없으면 **Homebrew**를 쓴다. 목록 하나(Brewfile)로 재현되고 지우기도 쉽다. 앱도 Homebrew cask로 설치한다. cask는 개발사가 올린 같은 파일을 받아 설치만 자동으로 해 주고, 설치 후에는 앱이 스스로 업데이트한다.
4. **Node는 버전 관리 도구(fnm)로** 설치한다. 프로젝트마다 다른 버전을 쓰기 때문이다.

## 갱신하는 법

- 설치가 실패하거나 설치 방법이 바뀐 것 같으면 먼저 공식 문서를 본다. 그다음 Brewfile·스크립트를 고치고, 아래 표에서 그 줄의 확인일을 갱신한다.
- 새 기기를 들이기 전에 표 전체 링크를 한 번 확인한다.

## 기본

| 도구 | 우리 설치 방법 | 공식 문서 | 비고 | 확인일 |
|---|---|---|---|---|
| Xcode 명령줄 도구 | `xcode` 단계 | [Apple](https://developer.apple.com/documentation/xcode/installing-the-command-line-tools/) | git이 여기 들어 있다 | 2026-10-07 |
| Homebrew | `homebrew` 단계 (공식 설치 스크립트) | [docs.brew.sh](https://docs.brew.sh/Installation) | Apple Silicon은 최신 설치기, Intel은 지원 종료 전 공식 설치기 버전 고정. Intel은 Tier 3 → [설치 안내](development/homebrew.md#intel-mac). 설치 후 `brew shellenv`를 셸 설정에 넣는다 → [`.zprofile`](home/zsh/.zprofile) | 2026-10-07 |
| Brewfile | `brew bundle` | [docs.brew.sh](https://docs.brew.sh/Brew-Bundle-and-Brewfile) | | 2026-10-07 |
| gh | `Brewfile` | [GitHub](https://github.com/cli/cli/blob/trunk/docs/install_macos.md) | Homebrew가 공식 권장 방법 | 2026-10-07 |
| Infisical CLI | `Brewfile` (`infisical/get-cli` tap) | [Infisical](https://infisical.com/docs/cli/overview) | 공식 tap. 기기마다 `infisical login`. Paseo 데몬 비밀번호·배치표(`/paseo-hosts`)와 음성 키·OpenCode 계정(`/ai`)을 읽는다 | 2026-12-15 |
| gitleaks | `Brewfile` | [GitHub](https://github.com/gitleaks/gitleaks) | 이 저장소의 커밋 전 비밀값 검사용. 기능 추가는 끝났고 보안 패치만 나온다 (후속 도구는 Betterleaks) | 2026-10-07 |
| Tailscale 앱 | `cask "tailscale-app"` | [tailscale.com](https://tailscale.com/docs/install/mac) | Standalone 버전, 공식 권장. `tailscale` 명령어는 PATH에 두지 않는다. doctor는 앱에 든 명령어로 연결·키 만료를 확인한다 (명령어가 필요하면 앱 설정 → [CLI integration](https://tailscale.com/docs/reference/tailscale-cli)) | 2026-10-20 |

## Node

| 도구 | 우리 설치 방법 | 공식 문서 | 비고 | 확인일 |
|---|---|---|---|---|
| fnm | `Brewfile` | [GitHub](https://github.com/Schniz/fnm) | Homebrew가 공식 방법 중 하나 | 2026-10-07 |
| Node | fnm (`runtimes` 단계) | [nodejs.org](https://nodejs.org/en/download) | fnm이 공식 권장 방법 중 하나 | 2026-10-07 |
| pnpm | `runtimes` 단계 (공식 설치 스크립트) | [pnpm.io](https://pnpm.io/installation) | Node와 따로 설치되는 단독 실행 파일. 프로젝트의 `packageManager`에 고정된 버전은 자동으로 받아 쓴다([`pmOnFail`](https://pnpm.io/settings/cli) 기본값). 업데이트는 `pnpm self-update` | 2026-10-07 |
| Vercel CLI | `runtimes` 단계 (pnpm 전역 설치) | [vercel.com](https://vercel.com/docs/cli) | 공식 문서의 pnpm 방법. `vercel upgrade --enable-auto`로 자동 업데이트를 켠다 ([문서](https://vercel.com/docs/cli/upgrade)). Homebrew `vercel-cli`는 공식 문서에 없다 | 2026-10-07 |

## 컨테이너

| 도구 | 우리 설치 방법 | 공식 문서 | 비고 | 확인일 |
|---|---|---|---|---|
| colima | `Brewfile` | [GitHub](https://github.com/abiosoft/colima) | Homebrew가 첫 번째 방법 | 2026-10-07 |
| docker 명령어 | `Brewfile` | [colima](https://github.com/abiosoft/colima), [Homebrew](https://formulae.brew.sh/formula/docker) | colima 문서가 `brew install docker`를 안내한다. Docker Desktop 없이 명령어만 설치 | 2026-10-07 |

## 에이전트

| 도구 | 우리 설치 방법 | 공식 문서 | 비고 | 확인일 |
|---|---|---|---|---|
| Claude Code | `agents` 단계 (공식 설치 스크립트) | [code.claude.com](https://code.claude.com/docs/en/setup) | 공식 권장. 스스로 업데이트되고, 자동 갱신이 하루에 한 번 `claude update`도 실행한다 | 2026-11-18 |
| Claude 앱 | `cask "claude"` | [claude.com](https://claude.com/download) | | 2026-10-07 |
| Codex CLI | `agents` 단계 (공식 설치 스크립트) | [learn.chatgpt.com](https://learn.chatgpt.com/docs/codex/cli) | 공식 기본 방법. `~/.local/bin`에 설치된다. 자체 업데이트는 직접 실행할 때만 돌아서 자동 갱신이 하루에 한 번 `codex update`를 실행한다 ([agents/codex.md](agents/codex.md)) | 2026-11-18 |
| ChatGPT 앱 | `cask "chatgpt"` | [learn.chatgpt.com](https://learn.chatgpt.com/docs/app) | 2026-07부터 Codex 앱이 ChatGPT 앱에 합쳐졌다 ([changelog](https://learn.chatgpt.com/docs/changelog)). 업데이트가 잦아 Homebrew가 OpenAI보다 먼저 새 버전으로 올라가 설치가 실패할 때가 있다. 하루쯤 뒤 다시 하거나 공식 페이지에서 받는다 | 2026-10-07 |
| Paseo | `cask "paseo"` | [paseo.sh/download](https://paseo.sh/download), [paseo.sh/docs](https://paseo.sh/docs) | cask가 앱 안의 `paseo` CLI도 연결한다 | 2026-10-07 |
| Antigravity CLI (`agy`) | `cask "antigravity-cli"` (Apple Silicon·Intel) | [antigravity.google](https://antigravity.google/product/antigravity-cli), [Paseo](https://paseo.sh/docs/supported-providers/antigravity.md) | Paseo에서 Gemini 모델(Gemini Cross-check·Scan Reviewer)과 `Opus (agy)`를 쓰는 경로. Gemini CLI는 개인 Google 계정 로그인이 막혀(Antigravity로 이전 안내) 쓰지 않는다. Homebrew 설치는 `agy update`가 꺼져 있어 `brew upgrade --cask antigravity-cli`로 갱신한다. 로그인은 기기마다 `agy`를 한 번 실행해 사용자가 한다 | 2026-11-21 |
| OpenCode | `agents` 단계 (v2 공식 설치 스크립트, `--no-modify-path`) | [opencode.ai](https://opencode.ai/docs/), [Paseo](https://paseo.sh/docs/supported-providers/opencode.md) | Paseo에서 OpenRouter 모델을 직접 골라 쓰는 경로(공유 프로필은 쓰지 않음). `~/.opencode/bin`에 설치되고 PATH는 `.zprofile`이 맡는다. 예전 `opencode.ai/install`과 npm `latest`는 v1에 머문다. Homebrew formula는 Apple Silicon·Tahoe 밖에서 소스 빌드라 쓰지 않는다. Paseo는 v2를 2.0.10 이상부터 받는다. 자동 갱신이 하루에 한 번 `opencode upgrade`(v2 안에서만)를 실행한다. OpenRouter 로그인은 기기마다 한 번 `paseo-api-key.py --openrouter`(Infisical)나 `opencode auth login`으로 한다 | 2026-11-21 |
| Pi | 직접 설치 (`pnpm add -g --ignore-scripts @earendil-works/pi-coding-agent`, [agents/paseo.md](agents/paseo.md#openrouter-모델-opencodepi)) | [pi.dev](https://pi.dev), [Paseo](https://paseo.sh/docs/supported-providers/pi.md) | Paseo 선택용 프로필 `DeepSeek (Pi)`로 OpenRouter의 DeepSeek을 쓰는 경로. 쓸 기기에만 설치하며 bootstrap이 설치·갱신하지 않는다. 공식 설치 스크립트(`pi.dev/install.sh`)는 대화형이고, 공식 문서의 npm 전역 설치는 Node 버전별로 깔려서 Vercel CLI처럼 pnpm 전역(`~/Library/pnpm`)을 쓴다. Node 22.19 이상이 필요하다. 갱신은 `pi update`(pnpm 설치를 알아보고 `pnpm install -g --ignore-scripts`로 다시 설치). 공통 지시는 `~/.pi/agent/AGENTS.md` 링크로 읽는다. OpenRouter 키는 기기마다 한 번 `paseo-api-key.py --openrouter`(Infisical)로 `~/.pi/agent/auth.json`에 넣는다 | 2026-12-15 |

ripgrep은 따로 설치하지 않는다. Claude Code는 `rg`가 없으면 내장 ripgrep으로 대신하고, Codex CLI는 ripgrep을 함께 설치한다.

## 브라우저

| 도구 | 우리 설치 방법 | 공식 문서 | 비고 | 확인일 |
|---|---|---|---|---|
| Google Chrome | `cask "google-chrome"` | [Chrome](https://www.google.com/chrome/), [승인형 직접 연결](https://developer.chrome.com/docs/devtools/agents/use-cases/auto-connect) | 개인용. 사용자가 요청할 때만 에이전트가 연결하며 연결마다 사용자 승인. 원격 디버깅 허용은 처음 쓸 때 사용자가 Chrome에서 켠다 | 2026-10-18 |
| Google Chrome Beta | `cask "google-chrome@beta"` | [Chrome Beta](https://www.google.com/chrome/beta/) | 에이전트 전용. 개인 Chrome과 앱이 달라야 Dock·링크 열기가 섞이지 않는다. 전용 프로필·고정 포트(9333)로 띄워 승인 없이 연결 | 2026-10-19 |
| uv | Apple Silicon: `brew "uv"`. Intel: `homebrew` 단계의 공식 설치기 | [astral.sh](https://docs.astral.sh/uv/getting-started/installation/) | Intel은 Rust·LLVM 소스 빌드를 피하고 `~/.local/bin`에 공식 바이너리를 설치한다. 기존 CLI·셸 설정 유지. Browser Use를 Node와 독립된 도구 환경에 설치한다 | 2026-10-19 |
| Browser Use | `browser` 단계 (`uv tool install --python 3.12 browser-use`) | [공식 CLI](https://docs.browser-use.com/open-source/browser-use-cli) | 브라우저 작업 기본 도구. 공식 스킬을 Codex·Claude에 배치 → [운영 지침](agents/browser.md) | 2026-10-19 |

## 터널

| 도구 | 우리 설치 방법 | 공식 문서 | 비고 | 확인일 |
|---|---|---|---|---|
| cloudflared | `Brewfile` | [Cloudflare](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/) | Cloudflare Tunnel 연결 프로그램. Homebrew가 첫 번째 공식 방법 | 2026-10-07 |
