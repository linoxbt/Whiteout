/**
 * The hunt's board: Hollowmere in 3D when the browser has WebGL, the 2D mountain map
 * otherwise. Players can switch between them; the choice is remembered.
 */
import { lazy, Suspense, useState } from 'react';
import type { HuntTownProps } from '../town3d/HuntTown';
import { Legend, Mountain } from './Mountain';

const HuntTown = lazy(() => import('../town3d/HuntTown'));
const VIEW_KEY = 'whiteout.board';

function hasWebGL() {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    return false;
  }
}

let gl: boolean | null = null;

export function Board(p: HuntTownProps) {
  gl ??= hasWebGL();
  const [three, setThree] = useState(() => gl! && localStorage.getItem(VIEW_KEY) !== '2d');
  const flip = () => {
    setThree((t) => {
      localStorage.setItem(VIEW_KEY, t ? '2d' : '3d');
      return !t;
    });
  };
  const flat = (
    <>
      <Mountain {...p} />
      <Legend />
    </>
  );
  return (
    <div className="board">
      {three ? (
        <Suspense fallback={flat}>
          <HuntTown {...p} />
        </Suspense>
      ) : (
        flat
      )}
      {gl && (
        <button type="button" className="board-flip" onClick={flip}>
          {three ? 'Show the flat map' : 'Show the 3D town'}
        </button>
      )}
    </div>
  );
}
