const buf = [];

function log(tag, msg) {
  const line = `[${new Date().toISOString().slice(11, 19)}] [${tag}] ${msg}`;
  console.log(line);
  buf.push(line);
  if (buf.length > 200) buf.shift();
}

module.exports = { log, recent: (n = 40) => buf.slice(-n) };
