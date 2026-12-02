/**
 * For the move to Supabase. Paste into the LIVE Apps Script project as a new file, run
 * exportPropsForMove once from the editor, then delete this file again. It only reads.
 *
 * It writes the live Script Properties (counters, settings, once-only flags, push key) into one
 * private Drive file and logs its id: put that id in the bridge's PROPS_FILE_ID. The two secrets,
 * SECRET and GRAPH_CLIENT_SECRET, are left out on purpose: the owner copies them into the server's
 * .env by hand. Trash the Drive file once the import is done.
 */
function exportPropsForMove() {
  var p = PropertiesService.getScriptProperties().getProperties();
  delete p.SECRET; delete p.GRAPH_CLIENT_SECRET;
  var f = DriveApp.createFile('bestgas-script-properties-' + new Date().toISOString().slice(0, 10) + '.json', JSON.stringify(p), 'application/json');
  f.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);
  Logger.log('Properties: ' + Object.keys(p).length + '. PROPS_FILE_ID = ' + f.getId());
}
