import type { ReactNode } from 'react';
import { CustomerProgressRing } from './CustomerProgressRing';

/** The same status order across the native Host's setup and recovery screens. */
export function CustomerSetupStateHeader({title,description,active=false,titleClassName='text-2xl font-semibold',descriptionClassName='text-neutral-600',descriptionRole,className='space-y-4 text-center'}:{
  title:ReactNode;description?:ReactNode;active?:boolean;titleClassName?:string;descriptionClassName?:string;descriptionRole?:'status';className?:string;
}) {
  return <header className={className}>
    <CustomerProgressRing active={active} />
    <h1 className={titleClassName}>{title}</h1>
    {description && <div role={descriptionRole} className={descriptionClassName}>{description}</div>}
  </header>;
}
