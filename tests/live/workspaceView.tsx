import React from 'react';
import {createRoot} from 'react-dom/client';
import {Workspace} from '../../src/renderer/pages/Workspace';
createRoot(document.body).render(<Workspace host={()=>{}}/>);
