export function latestStableRelease(pages) {
  const releases = pages
    .flat()
    .filter(
      (release) =>
        !release.draft &&
        !release.prerelease &&
        /^v\d+\.\d+\.\d+$/.test(release.tag_name),
    );
  releases.sort((a, b) => {
    const left = a.tag_name.slice(1).split(".").map(BigInt);
    const right = b.tag_name.slice(1).split(".").map(BigInt);
    for (let i = 0; i < 3; i++) {
      if (left[i] !== right[i]) return left[i] > right[i] ? -1 : 1;
    }
    return 0;
  });
  if (!releases.length)
    throw new Error("No published stable SemVer release found");
  return releases[0].tag_name;
}

if (
  process.argv[1] &&
  import.meta.url === new URL(process.argv[1], "file:").href
) {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  process.stdout.write(latestStableRelease(JSON.parse(input)));
}
