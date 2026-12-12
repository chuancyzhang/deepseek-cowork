import {HostProvider} from './host/Host';
import WorkbenchMount from './plugins/WorkbenchMount';
import {ReusableTaskDialog} from './ReusableTask';
import {TaskTransferDialog} from './HomeWorkspace';
import HostRecovery from './host/Recovery';
import AppNavigation from './AppNavigation';
import {AppDialogs} from './plugins/AppLibrary';
export default function App() {
  return <div className="window-shell"><HostProvider><AppNavigation/><div className="window-content"><WorkbenchMount/><HostRecovery/><AppDialogs/><ReusableTaskDialog/><TaskTransferDialog/></div></HostProvider></div>;
}
