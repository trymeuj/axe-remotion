import fs from "node:fs/promises";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const outDir = path.join(root, "public/x-reference");
const blipbird = process.argv.includes("--blipbird");
const origin = blipbird ? "https://api.blipbird.com" : "https://api.twitterapi.io";
const keyName = blipbird ? "BLIPBIRD_API_KEY" : "TWITTERAPI_IO_KEY";
const apiKey = process.env[keyName]?.trim();

if (!apiKey) throw new Error(`${keyName} is missing. Set it in your shell before running this script.`);
if (blipbird && apiKey === process.env.TWITTERAPI_IO_KEY?.trim()) {
  throw new Error("Use a separate BLIPBIRD_API_KEY for --blipbird.");
}

await fs.mkdir(path.join(outDir, "avatars"), {recursive: true});

const apiGet = async (pathname) => {
  const response = await fetch(origin + pathname, {
    redirect: "error",
    headers: {"x-api-key": apiKey, "Content-Type": "application/json"},
  });
  if (!blipbird && response.status === 410) {
    throw new Error("TwitterAPI.io discontinued (410). Use --blipbird with a separate BLIPBIRD_API_KEY.");
  }
  if (!response.ok) throw new Error(`${origin} returned HTTP ${response.status}`);
  const result = await response.json();
  if (blipbird && result.status !== "success") throw new Error("X reference lookup failed");
  return result;
};

const downloadAvatar = (user, handle) => {
  if (blipbird && (user.userName?.toLowerCase() !== handle.toLowerCase() ||
      new URL(user.profilePicture).origin !== "https://pbs.twimg.com")) {
    throw new Error(`Unexpected avatar for ${handle}`);
  }
  const url = user.profilePicture.replace("_normal", "_400x400");
  return fetch(url, {redirect: blipbird ? "error" : "follow"});
};

if (process.argv.includes("--viewer-avatar")) {
  const result = await apiGet("/twitter/user/info?userName=ujjwalmathur03");
  if (result.status !== "success" || !result.data?.profilePicture) {
    throw new Error("Viewer profile lookup failed");
  }
  const avatarResponse = await downloadAvatar(result.data, "ujjwalmathur03");
  if (!avatarResponse.ok) throw new Error("Viewer avatar download failed");
  await fs.writeFile(path.join(outDir, "avatars", "ujjwalmathur03.jpg"), Buffer.from(await avatarResponse.arrayBuffer()));
  console.log("Saved the viewer profile avatar.");
  process.exit(0);
}

const handles = ["thejustinwelsh", "SahilBloom"];
const profiles = [];

for (const handle of handles) {
  const result = await apiGet(`/twitter/user/info?userName=${encodeURIComponent(handle)}`);
  if (result.status !== "success" || !result.data) throw new Error(`Profile lookup failed: ${handle}`);
  const user = result.data;
  profiles.push({
    id: user.id,
    userName: user.userName,
    name: user.name,
    profilePicture: user.profilePicture,
    followers: user.followers,
    description: user.description,
    isBlueVerified: user.isBlueVerified,
  });

  const avatarResponse = await downloadAvatar(user, handle);
  if (!avatarResponse.ok) throw new Error(`Avatar download failed: ${handle}`);
  await fs.writeFile(
    path.join(outDir, "avatars", `${handle}.jpg`),
    Buffer.from(await avatarResponse.arrayBuffer()),
  );
}

const justin = profiles.find((profile) => profile.userName.toLowerCase() === "thejustinwelsh");
if (!/^\d+$/.test(justin?.id)) throw new Error("Missing creator ID for timeline lookup");
const timeline = await apiGet(
  `/twitter/user/tweet_timeline?userId=${encodeURIComponent(justin.id)}&includeReplies=false`,
);
const tweets = timeline.tweets ?? timeline.data?.tweets;
if ((timeline.status != null && timeline.status !== "success") || !Array.isArray(tweets)) {
  throw new Error("Timeline lookup failed. Keeping the existing creators.json.");
}
const relevant = tweets
  .filter((tweet) => /repl|comment|conversation|audience|grow|attention|engag/i.test(tweet.text ?? ""))
  .slice(0, 12)
  .map((tweet) => ({
    id: tweet.id,
    text: tweet.text,
    likeCount: tweet.likeCount,
    replyCount: tweet.replyCount,
    retweetCount: tweet.retweetCount,
    viewCount: tweet.viewCount,
    bookmarkCount: tweet.bookmarkCount,
    createdAt: tweet.createdAt,
    url: tweet.url,
  }));

await fs.writeFile(
  path.join(outDir, "creators.json"),
  JSON.stringify({fetchedAt: new Date().toISOString(), profiles, relevantJustinWelshPosts: relevant}, null, 2),
);

console.log(`Saved ${profiles.length} verified creator profiles, ${relevant.length} relevant posts, and local avatars.`);
