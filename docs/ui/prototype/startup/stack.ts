const [mainP, subP, out] = Bun.argv.slice(2);
const main = await Bun.file(mainP).text(), sub = await Bun.file(subP).text();
const subBody = sub.replace(/<style>[\s\S]*?<\/style>/, "").replace('<div class="wrap">', '<div class="wrap" style="margin-top:28px">');
await Bun.write(out, `<!doctype html><meta charset="utf-8"><title>Startup cost · 7e1c3a56</title>${main}${subBody}`);
