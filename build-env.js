const fs = require('fs');

const e = process.env;
const url = e.SUPABASE_URL || e.NEXT_PUBLIC_SUPABASE_URL || e.VITE_SUPABASE_URL || e.PUBLIC_SUPABASE_URL || '';
const key = e.SUPABASE_ANON_KEY || e.NEXT_PUBLIC_SUPABASE_ANON_KEY || e.VITE_SUPABASE_ANON_KEY || e.PUBLIC_SUPABASE_ANON_KEY || e.SUPABASE_KEY || '';

fs.writeFileSync('env.js', 'window.__ENV__ = ' + JSON.stringify({ SUPABASE_URL: url, SUPABASE_ANON_KEY: key }) + ';\n');
console.log('Generated env.js (configured:', Boolean(url && key), ')');
