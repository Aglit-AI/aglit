import React, { useState } from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {MemoryRouter} from 'react-router-dom';
import '../runtime-ui/src/i18n';
import {ApprovalOversightDialog} from '../runtime-ui/src/components/ApprovalOversightDialog';
import '../runtime-ui/src/index.css';
function Preview() {
 const [invitations,setInvitations]=useState([{teamId:'qa-team',teamName:'Design team',managerName:'Agle',managerEmail:'manager@example.com',status:'pending' as const}]);
 const [outcome,setOutcome]=useState('');
 return <><ApprovalOversightDialog isOpen onClose={()=>{}} items={[]} onDecision={async()=>{throw Error('No chat approvals in this QA preview')}} onResolved={()=>{}} onRefresh={()=>{}} teamInvitations={{invitations,loading:false,error:'',refresh:async()=>({}) as any,decide:async(_teamId,action)=>{setOutcome(action==='accept'?'Invitation accepted.':'Invitation rejected.');setInvitations([]);}}}/><p role="status" style={{position:'fixed',bottom:16,left:16,zIndex:100150}}>{outcome}</p></>;
}
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><Preview/></MemoryRouter></QueryClientProvider>);
