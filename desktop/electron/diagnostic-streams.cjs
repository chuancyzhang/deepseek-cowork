// A launcher can exit while a BrowserWindow is still alive. Electron writes
// its own warnings to stderr, outside our logger. Handle only closed log pipes,
// never the backend protocol, child-process errors or uncaught exceptions.
function monitorDiagnosticStreams(onDisconnect, streams = {stdout: process.stdout, stderr: process.stderr}) {
  for (const [name, stream] of Object.entries(streams)) {
    if (!stream?.on) continue;
    let reported = false;
    stream.on('error', error => {
      if (error.code !== 'EPIPE') throw error;
      if (reported) return;
      reported = true;
      onDisconnect(name);
    });
  }
}

module.exports = {monitorDiagnosticStreams};
