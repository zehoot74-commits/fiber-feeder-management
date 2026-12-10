/* FIBER – חיבור ל-Supabase (התחברות + מאגר נתונים משותף בזמן אמת).
   פועל רק אם config.js מכיל כתובת ומפתח. אחרת האתר עובד במצב מקומי. */
(function () {
  var C = window.FIBER_CONFIG;
  if (!C || !C.supabaseUrl || !C.supabaseKey || !window.supabase) return;

  function el(html) { var d = document.createElement('div'); d.innerHTML = html; return d.firstElementChild; }
  var STYLE = 'position:fixed;inset:0;z-index:200;background:#16324f;display:flex;align-items:center;justify-content:center;padding:16px;font-family:Heebo,system-ui,sans-serif;direction:rtl';

  function loginUI(sb, msg) {
    return new Promise(function (resolve) {
      var box = el('<div style="' + STYLE + '"><form style="background:#fff;border-radius:14px;padding:28px 26px;width:min(380px,100%);box-shadow:0 20px 60px #0008">' +
        '<h2 style="margin:0 0 4px;color:#16324f">FIBER</h2><div style="color:#626f86;margin-bottom:18px">ניהול ובקרה לצירי הזנה · התחברות</div>' +
        '<label style="font-size:12px;color:#626f86">שם משתמש</label><input id="fu" autocomplete="username" style="width:100%;margin:4px 0 12px;padding:10px;border:1px solid #dfe3ea;border-radius:8px;font:inherit">' +
        '<label style="font-size:12px;color:#626f86">סיסמה</label><input id="fp" type="password" autocomplete="current-password" style="width:100%;margin:4px 0 14px;padding:10px;border:1px solid #dfe3ea;border-radius:8px;font:inherit">' +
        '<div id="fe" style="color:#b02a37;min-height:20px;margin-bottom:6px;font-size:13px"></div>' +
        '<button style="width:100%;padding:11px;border:0;border-radius:8px;background:#0c66e4;color:#fff;font:inherit;font-weight:700;cursor:pointer">כניסה</button></form></div>');
      document.body.appendChild(box);
      if (msg) box.querySelector('#fe').textContent = msg;
      box.querySelector('form').addEventListener('submit', function (ev) {
        ev.preventDefault();
        var u = box.querySelector('#fu').value.trim(), p = box.querySelector('#fp').value;
        if (!u || !p) return;
        var email = u.indexOf('@') > -1 ? u : u + '@fiber.local';
        box.querySelector('#fe').textContent = 'מתחבר…';
        sb.auth.signInWithPassword({ email: email, password: p }).then(function (r) {
          if (r.error || !r.data || !r.data.session) { box.querySelector('#fe').textContent = 'שם משתמש או סיסמה שגויים'; return; }
          box.remove(); resolve(r.data.session);
        }).catch(function () { box.querySelector('#fe').textContent = 'שגיאת תקשורת'; });
      });
    });
  }

  function makeDb(sb) {
    var pk = function (t) { return t === 'subs' ? 'key' : 'id'; };
    var toRow = function (t, id, v) {
      if (t === 'subs') return { key: id, j: v.j };
      if (t === 'meta') return { id: id, j: v.j };
      return { id: id, ts: v.ts, type: v.type || 'sys', msg: v.msg };
    };
    var fromRow = function (t, r) { return t === 'logs' ? { id: r.id, ts: Number(r.ts), type: r.type, msg: r.msg } : { j: r.j }; };
    var snapOf = function (t, rows) {
      return { docs: rows.map(function (r) { return { id: r[pk(t)], data: function () { return fromRow(t, r); } }; }), empty: !rows.length, metadata: { fromCache: false } };
    };
    function listen(t, fetcher, cb) {
      var alive = true, busy = false, again = false;
      function run() {
        if (busy) { again = true; return; }
        busy = true;
        Promise.resolve(fetcher()).then(function (r) { if (alive && r && !r.error) cb(r.data || []); }).catch(function () {}).then(function () { busy = false; if (again) { again = false; run(); } });
      }
      run();
      var ch = sb.channel('rt-' + t + '-' + Math.random().toString(36).slice(2))
        .on('postgres_changes', { event: '*', schema: 'public', table: t }, run).subscribe();
      var poll = setInterval(run, 30000);
      return function () { alive = false; clearInterval(poll); try { sb.removeChannel(ch); } catch (e) {} };
    }
    function docRef(t, id) {
      return {
        id: id,
        set: async function (v) {
          var row = toRow(t, id, v), key = pk(t);
          var upd = Object.assign({}, row); delete upd[key];
          var a = await sb.from(t).update(upd).eq(key, id).select(key);
          if (a.error) throw a.error;
          if (a.data && a.data.length) return;
          var b = await sb.from(t).insert(row);
          if (b.error) {
            if (b.error.code === '23505') { var c = await sb.from(t).update(upd).eq(key, id); if (c.error) throw c.error; return; }
            throw b.error;
          }
        },
        delete: async function () { var r = await sb.from(t).delete().eq(pk(t), id); if (r.error) throw r.error; },
        onSnapshot: function (cb) {
          return listen(t, function () { return sb.from(t).select('*').eq(pk(t), id); }, function (rows) {
            var r = rows[0]; cb({ exists: !!r, id: id, data: function () { return r ? fromRow(t, r) : null; }, metadata: { fromCache: false } });
          });
        }
      };
    }
    function coll(t, order, lim) {
      return {
        doc: function (id) { return docRef(t, id); },
        orderBy: function (f, d) { return coll(t, [f, d], lim); },
        limit: function (n) { return coll(t, order, n); },
        onSnapshot: function (cb) {
          return listen(t, function () {
            var q = sb.from(t).select('*');
            if (order) q = q.order(order[0], { ascending: order[1] !== 'desc' });
            if (lim) q = q.limit(lim);
            return q;
          }, function (rows) { cb(snapOf(t, rows)); });
        }
      };
    }
    return { collection: function (t) { return coll(t); }, doc: function (p) { var a = p.split('/'); return docRef(a[0], a[1]); } };
  }

  window.FIBER_PROVIDER = async function () {
    var sb = window.supabase.createClient(C.supabaseUrl, C.supabaseKey);
    var s = (await sb.auth.getSession()).data.session;
    var msg = '';
    for (;;) {
      if (!s) s = await loginUI(sb, msg);
      var pr = await sb.from('profiles').select('name,role').eq('id', s.user.id).maybeSingle();
      if (pr.error) {
        await sb.auth.signOut(); s = null;
        msg = 'שגיאת גישה למסד הנתונים: ' + (pr.error.message || pr.error.code) + ' (יש להריץ את בלוק ה-GRANT מ-schema.sql)';
        continue;
      }
      if (pr.data && pr.data.role) {
        return {
          db: makeDb(sb), role: pr.data.role, name: pr.data.name || '',
          logout: async function () { await sb.auth.signOut(); try { localStorage.removeItem('fiber-jira-v1'); } catch (e) {} location.reload(); }
        };
      }
      await sb.auth.signOut(); s = null;
      msg = 'למשתמש הזה אין הרשאת גישה. פנה למנהל המערכת.';
    }
  };
})();
