# tsx는 같은 소스도 작업 폴더별로 따로 캐시하고 시작할 때마다 캐시 폴더 전체를 읽는다.
# 0이나 false도 비어 있지 않으면 캐시를 끄므로 다시 켜려면 변수를 unset한다.
export TSX_DISABLE_CACHE=1
