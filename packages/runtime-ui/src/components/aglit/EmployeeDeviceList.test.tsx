import { render, screen } from '@testing-library/react';
import { EmployeeDeviceList } from './EmployeeDeviceList';
const devices=[
 {deviceId:'host',displayName:'MacBook Pro',kind:'laptop',capabilities:['screen_view']},
 {deviceId:'sim',displayName:'iPhone 17 simulator',kind:'phone',capabilities:['screen_view']},
 {deviceId:'pixel',displayName:'Pixel XL',kind:'phone',capabilities:['screen_view']},
 {deviceId:'printer',displayName:'Bambu printer',kind:'printer',capabilities:['screen_view']},
];
const inventory={value:{success:true,action:'list_devices',employees:[{employee_id:'employee',device_id:'host',devices}]}};
it('renders every saved companion name from a selector-owned snapshot without selecting that employee',()=>{
 render(<EmployeeDeviceList deviceId="host" employeeName="Dev" inventory={inventory}/>);
 for(const name of ['iPhone 17 simulator','Pixel XL','Bambu printer'])expect(screen.getByText(name)).toBeDefined();
 expect(screen.queryByText('MacBook Pro')).toBeNull();
});
it('includes the primary device for native remote rows while rejecting other hosts inventory',()=>{
 const view=render(<EmployeeDeviceList deviceId="host" employeeName="Dev" inventory={inventory} includePrimary/>);
 expect(screen.getByText('MacBook Pro')).toBeDefined();
 view.rerender(<EmployeeDeviceList deviceId="other-host" employeeName="Other Dev" inventory={inventory}/>);
 expect(screen.queryByText('Bambu printer')).toBeNull();
});
it('reports unavailable inventory instead of presenting the laptop as a complete list',()=>{
 render(<EmployeeDeviceList deviceId="host" employeeName="Dev" inventory={{value:{
  success:true,action:'list_devices',employees:[],unavailable_devices:[{device_id:'host'}],
 }}}/>);
 expect(screen.getByRole('status').textContent).toContain('Devices unavailable');
});
