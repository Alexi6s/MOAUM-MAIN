let quiet = false;
export const setQuiet = (q) => { quiet = q; };
const ts = () => new Date().toISOString();
export const log = {
  info: (...a) => { if (!quiet) console.log(ts(), 'INFO ', ...a); },
  warn: (...a) => { if (!quiet) console.warn(ts(), 'WARN ', ...a); },
  error: (...a) => console.error(ts(), 'ERROR', ...a),
};
