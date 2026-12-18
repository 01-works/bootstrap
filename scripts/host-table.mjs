// 기기 배치표(Infisical /paseo-hosts의 HOST_WORK)의 형식. 줄마다 "serverId work값 [이름]", #부터 줄 끝은 주석이다.
export const SERVER_ID = /^[A-Za-z0-9_-]+$/;
const WORK = /^[가-힣A-Za-z0-9_-]+(,[가-힣A-Za-z0-9_-]+)*$/;
const WORK_MAX = 256;  // Paseo는 metadata 값을 4096자까지 받는다
const LABEL = /^[가-힣A-Za-z0-9_.-]{1,64}$/;  // 공백은 줄의 칸 구분이라 쓰지 않는다

export const isShared = work => (work ?? '').split(',').includes('공용');
export const personalHosts = table => new Map([...table].filter(([, entry]) => !isShared(entry.work)));

// 배치표 내용 → Map(serverId → { work, label }). 이름을 적지 않은 줄은 label이 없다.
// 틀린 줄이 하나라도 있으면 전체를 쓰지 않는다(일부만 맞추지 않는다).
export function parseHosts(text) {
  const table = new Map();
  text.split('\n').forEach((raw, index) => {
    const fields = raw.replace(/#.*/, '').trim().split(/\s+/).filter(Boolean);
    if (!fields.length) return;
    const [id, work, label] = fields;
    if (fields.length < 2 || fields.length > 3 || !SERVER_ID.test(id) || !WORK.test(work) || work.length > WORK_MAX
        || (label !== undefined && !LABEL.test(label))) {
      throw new Error(`줄 ${index + 1}: "serverId work값 [이름]" 형식이 아닙니다 (serverId는 영숫자·_·-, work는 한글·영숫자·_·-를 쉼표로 이은 ${WORK_MAX}자 이하, 이름은 공백 없이 한글·영숫자·_·.·- 64자 이하)`);
    }
    if (table.has(id)) throw new Error(`줄 ${index + 1}: serverId가 중복됩니다`);
    table.set(id, label === undefined ? { work } : { work, label });
  });
  return table;
}
