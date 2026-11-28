// Native setup/viewer only; guest product UI and AI runtime remain in the VM.
import {startMacDevelopmentController} from './mac-development-bootstrap';
if(!startMacDevelopmentController())require('../electron/customer-vm-controller-main');
