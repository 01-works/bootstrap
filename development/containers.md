# 컨테이너

Docker Desktop 대신 **colima**를 쓴다. colima가 Linux VM을 띄우고 그 안에서 Docker 엔진을 돌린다. 그 엔진을 다루는 `docker` 명령어는 Homebrew의 `docker`(Docker Desktop 없이 명령어만)로 설치한다. 모두 `Brewfile`.

```sh
colima start                      # 기본 VM 시작
colima start --cpu 4 --memory 8   # 자원 지정
colima list                       # VM 목록
colima stop                       # 다 쓰면 끄기
docker ps
```

- `docker compose`, `docker buildx`는 쓰는 프로젝트가 없어서 설치하지 않는다. 필요해지면 `brew install docker-compose`(또는 `docker-buildx`) 후 `~/.docker/cli-plugins`에 연결한다 (Homebrew 설치 안내 참고).
- 로그인할 때 자동으로 켜지 않는다. VM은 켜져 있는 동안 메모리를 차지하므로 필요할 때 켜고 다 쓰면 끈다. 재부팅 후에도 늘 떠 있어야 하는 컨테이너가 생기면 그때 `brew services start colima`로 자동 시작을 켠다.
- 프로필(`colima start -p <이름>`)로 VM을 여러 개 둘 수 있다. 다 쓴 VM은 `colima delete -p <이름>`으로 지워야 디스크가 돌아온다.

## 메모리 주의

VM에 준 메모리는 macOS에서 그만큼 빠진다. 16GB 기기에서 8GB VM을 돌리면 스왑을 많이 쓴다.

## 열린 파일 누수 주의

Colima VM(VZ·virtiofs)의 공유 폴더에서 `pnpm install` 등으로 파일을 대량으로 다루면 폴더를 지운 뒤에도 게스트 캐시 때문에 macOS 파일 핸들이 열린 채로 남을 수 있다. 열린 파일 수가 시스템 한도(`kern.maxfiles`)에 도달하면 `ENFILE` 오류로 새 프로세스 실행이 실패하고, Orca 데몬이 종료돼 모든 에이전트의 연결이 끊길 수 있다.

평소 `kern.num_files`는 `kern.maxfiles`의 몇 % 수준이다. 다음 명령으로 사용량과 한도를 확인한다.

```sh
sysctl kern.num_files kern.maxfiles
```

공유 환경에서는 유휴 상태라도 VM을 자동으로 중지하지 않는다. 어느 한 곳에라도 대기·예약·점유 중인 작업이 있거나 Docker가 응답하지 않거나 상태를 확인할 수 없으면 모든 VM 조작과 수동 캐시 비우기를 보류한다. 작업 큐나 잠금은 강제로 해제하지 않는다.

유일한 예외는 승인된 일부 대상에 15분 간격의 타이머를 설치하고 그 타이머로 게스트의 dentry·inode 캐시를 회수하는 것이다. 첫 실행 후 열린 파일 수가 줄었지만 장기 효과는 아직 확인되지 않았다.
