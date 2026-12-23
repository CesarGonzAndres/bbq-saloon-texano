#!/usr/bin/env python3
"""Genera demo-admin/index.html a partir de admin/index.html.
La demo NO carga config.js (sin clave de Supabase), fuerza transporte demo (localStorage),
no pide PIN (se elige rol) y trae banner DEMO con "Cambiar rol" y "Reiniciar datos".
Ejecutar tras cambiar admin/index.html:  python3 tools/build-demo-admin.py"""
import re, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
s = (root / 'admin/index.html').read_text(encoding='utf-8')

def must(old, new, count=1):
    global s
    assert s.count(old) == count, (old[:60], s.count(old))
    s = s.replace(old, new)

# 1) sin config.js: transporte demo fijo, sin clave
must('<script src="../config.js"></script>', '<script>window.BBQ_CONFIG={transport:"demo"};</script>')
# 2) scripts hermanos de admin/ -> ../admin/
s = re.sub(r'<script src="((?:qrcode|inventario|satisfaccion-plus|caja-turnos|reportes)\.js)"></script>', r'<script src="../admin/\1"></script>', s)
# 3) nunca supabase
must("const SB=!!(window.BBQ_CONFIG&&window.BBQ_CONFIG.transport=='supabase')&&!/[?&]demo=1/.test(location.search);", "const SB=false;")
# 4) elegir rol entra directo, sin PIN
must("pick:d=>renderLogin(S.users.find(u=>u.id==d.id))", "pick:d=>startApp(S.users.find(u=>u.id==d.id))")
must("Modo demo: el acceso por PIN vive en el navegador y no es seguridad real. Para producción se necesita inicio de sesión en el servidor.",
     "Demo abierta: sin usuario ni contraseña. Elige un rol para recorrer el panel con datos de ejemplo; nada de esto toca la base de datos real.")
# 4b) arrancar cuando ya cargaron los módulos (caja-turnos.js define el rol mesero; si no, el selector falla al recargar)
must("(function(){if(SB){BBQOrders.whoAmI()", "document.addEventListener('DOMContentLoaded',function(){if(SB){BBQOrders.whoAmI()")
must("if(u)startApp(u);else renderLogin()})();", "if(u)startApp(u);else renderLogin()});")
# 5) encuesta del cliente (enlace relativo) -> la de admin/
must("const base=location.href.replace(/[^/]*$/,'')+'encuesta.html?o=';", "const base=new URL('../admin/encuesta.html?o=',location.href).href;")
# 6) banner
old_banner = re.search(r'<div id="demo">.*?</div>', s).group(0)
s = s.replace(old_banner, '<div id="demo"><b>DEMO</b> · datos de ejemplo, no son reales · todo se guarda solo en tu navegador · '
  '<a href="#" id="demo-role">Cambiar rol</a> · <a href="#" id="demo-reset">Reiniciar datos</a> · <a href="../admin/">Panel real (con login)</a></div>')
s = s.replace('<meta charset="utf-8">', '<meta charset="utf-8"><meta name="robots" content="noindex,nofollow">', 1)
s = s.replace('</style>', '#demo a{color:#ffd9a0;text-decoration:underline;margin:0 2px}</style>', 1)
s = s.replace('</body>', '''<script>
/* login laxo de la demo: acepta cualquier correo/contraseña (incluso vacíos); no valida ni guarda nada */
renderLogin=function(){
 var opts=S.users.filter(function(u){return u.active&&ROLES[u.role]}).map(function(u){return '<option value="'+u.id+'">'+esc(ROLES[u.role].label)+' · '+esc(u.name)+'</option>'}).join('');
 $('#lbox').innerHTML='<div class="brand"><div class="logo big"><img src="../logo.png" alt="" width="96" height="96"></div><div><b>BBQ Smoke House</b><span>Centro de operaciones · La Mesa, Cundinamarca</span></div></div>'+
 '<style>#dmf input{letter-spacing:normal!important;text-align:left!important;font-size:15px!important;width:100%;box-sizing:border-box}#dmf input::placeholder{letter-spacing:normal}</style><form id="dmf" class="pinbox"><label for="dme">Correo</label><input id="dme" type="text" autocomplete="off" placeholder="cualquiera, ej. demo@correo.com" autofocus><label for="dmp">Contraseña</label><input id="dmp" type="password" autocomplete="off" placeholder="cualquiera"><label for="dmr">Entrar como</label><select id="dmr">'+opts+'</select>'+
 '<button class="btn big" type="submit" style="margin-top:14px">Entrar</button><p class="note" style="margin-top:12px">Demo abierta: puedes escribir lo que quieras (o nada) y entrar. No se valida ni se guarda ninguna contraseña, y los datos son de ejemplo, no los reales.</p></form>';
 $('#dmf').addEventListener('submit',function(e){e.preventDefault();startApp(S.users.find(function(u){return u.id==$('#dmr').value}))})};
document.getElementById('demo-role').onclick=function(e){e.preventDefault();sessionStorage.removeItem('bbqUser');location.hash='';location.reload()};
document.getElementById('demo-reset').onclick=function(e){e.preventDefault();if(!confirm('Se borran los datos de prueba de este navegador y vuelve el ejemplo original. ¿Seguro?'))return;
 Object.keys(localStorage).filter(function(k){return /^bbq/i.test(k)}).forEach(function(k){localStorage.removeItem(k)});sessionStorage.clear();location.hash='';location.reload()};
</script></body>''')
assert 'supabase.co' not in s and 'sb_publishable' not in s
(root / 'demo-admin/index.html').write_text(s, encoding='utf-8')
print('ok', len(s))
