# Ingot Swap

Node.js 24에서 `node server.mjs`를 실행하고 <http://127.0.0.1:3000>에서 엽니다.

코룸·리프톤·세렌트 주괴의 1:1 교환글을 등록하고 검색합니다. 1세트는 64개이며 검색과 저장에는 낱개로 합산한 수량을 사용합니다. 검색과 목록은 모두 글 작성자가 내놓은 주괴와 찾는 주괴 순서로 표시합니다.

Java 이름은 영문·숫자·밑줄 3~16자로 입력합니다. 선택으로 입력한 띵타이쿤 닉네임은 목록의 표시 이름으로 사용합니다. 글은 SQLite에 저장되며 기존 데이터베이스는 실행 시 자동 갱신됩니다.

## Discord 로그인

1. [Discord Developer Portal](https://discord.com/developers/applications)에서 애플리케이션을 만들고, OAuth2의 Redirects에 `http://127.0.0.1:3000/auth/discord/callback`을 등록합니다.
2. `.env.example`을 `.env`로 복사하고 `DISCORD_CLIENT_ID`와 `DISCORD_CLIENT_SECRET`을 로컬 파일에 입력합니다. `DISCORD_REDIRECT_URI`는 Portal에 등록한 주소와 같아야 합니다.
3. `node --env-file=.env server.mjs`로 실행하고 <http://127.0.0.1:3000>에서 Log in을 누릅니다.

첫 로그인 때 Java 이름과 선택 한글 닉네임을 등록합니다. 이후 Profile에서 이름을 바꾸면 기존 교환글의 표시에도 적용됩니다. 로그인 설정을 활성화하면 글쓰기에 Discord 계정이 필요합니다. 작성에 사용했던 브라우저에서는 My posts의 **이전 교환글 가져오기** 버튼으로 기존 글을 옮길 수 있습니다. 로그인 설정이 비어 있는 로컬 개발 환경은 기존 브라우저 쿠키 방식으로 동작합니다.

주괴 아이콘 출처는 [띵타이쿤 온라인 공식 위키](https://wiki.ddingtycoon.kr/ko/articles/세레니티-아이템-85e4c935)입니다.
