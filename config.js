/* Conexión a Supabase. La clave "publishable" es PÚBLICA por diseño (la seguridad la dan las reglas RLS de la base).
   NUNCA pongas aquí la clave secret/service_role. Para volver al modo demo (localStorage) borra transport o usa ?demo=1 en el panel. */
window.BBQ_CONFIG = {
  transport: 'supabase',
  supabaseUrl: 'https://ujlwjypzctpeiwtkqigm.supabase.co',
  supabaseKey: 'sb_publishable_mzuiSsZzD46HXAhMFW0kdg_DBpZACd1'
};
