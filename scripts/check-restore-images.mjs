import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

const source = process.argv[2];
const tagRefs = "refs/fast-restore/";
const photoExtension = /\.(?:jpe?g|png|webp|gif|avif)$/i;
const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1" };

function git(args, options = {}) {
  return execFileSync("git", args, {
    cwd: source,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 16 * 1024 * 1024,
    ...options,
  });
}

function photos(ref) {
  // 2026-12-12 W29: 원본 사진 준비 스크립트가 읽는 public/img의 래스터 형식 전체를 본다.
  // 크기별 사본은 빌드에서 생성되므로 원본 트리에서만 비교한다.
  const entries = git(["ls-tree", "-r", "-z", ref + "^{commit}", "--", "public/img"]).split("\0");
  const hashes = new Set();
  for (const entry of entries) {
    if (!photoExtension.test(entry)) continue;
    const blob = /^100(?:644|755) blob ([a-f0-9]{40})\t/.exec(entry);
    if (!blob) throw new Error("사진 파일 종류 확인 실패");
    hashes.add(blob[1]);
  }
  return hashes;
}

function comparePhotos() {
  if (!source) throw new Error("원본 경로 누락");
  const fetchEnv = { ...env };
  if (env.GH_TOKEN) {
    const auth = Buffer.from("x-access-token:" + env.GH_TOKEN).toString("base64");
    Object.assign(fetchEnv, {
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
      GIT_CONFIG_VALUE_0: "AUTHORIZATION: basic " + auth,
    });
  }
  const tags = "refs/tags/site-*";
  if (!git(["ls-remote", "--refs", "origin", tags], { env: fetchEnv, timeout: 15000 }).trim()) {
    return { skip: false, versions: 0 };
  }
  // 게시 꼬리표의 커밋 제목과 파일 내용은 출력하지 않는다. Git에는 각 꼬리표의 트리까지만 요청한다.
  git(["fetch", "--quiet", "--no-tags", "--prune", "--depth=1", "--filter=blob:none",
    "origin", "+" + tags + ":" + tagRefs + "site-*"], { env: fetchEnv, timeout: 90000 });
  const versions = git(["for-each-ref", "--format=%(refname)", tagRefs + "site-*"]).trim().split("\n").filter(Boolean);
  if (versions.length === 0) return { skip: false, versions: 0 };

  const unseen = photos("HEAD");
  let compared = 0;
  for (const version of versions) {
    for (const hash of photos(version)) unseen.delete(hash);
    compared += 1;
    if (unseen.size === 0) break;
  }
  return { skip: unseen.size === 0, versions: compared, newPhotos: unseen.size };
}

let result;
try {
  result = comparePhotos();
} catch (_) {
  // 비공개 저장소에서 받은 오류 원문도 공개 실행 기록에 출력하지 않는다.
  result = { skip: false };
}

if (result.skip) {
  const summary = `사진 검사 생략 — 새 사진 없음(비교한 버전 수 ${result.versions})`;
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
  console.log(summary);
} else if (result.versions) {
  console.log(`사진 검사 실행 — 새 사진 ${result.newPhotos}개(비교한 버전 수 ${result.versions})`);
} else {
  console.log(result.versions === 0 ? "사진 검사 실행 — 비교할 게시 버전 0개" : "사진 검사 실행 — 비교 결과를 확인하지 못함");
}
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `skip=${result.skip}\n`);
