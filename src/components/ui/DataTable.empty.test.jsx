import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import DataTable from './DataTable';
import EmptyState from './EmptyState';

const columns = [{ key: 'id', header: 'Order' }];
const table = (props) => <DataTable columns={columns} getRowId={(r) => r.id} fill {...props} />;

describe('DataTable with little or no data', () => {
  it('says what is missing when there are no rows', () => {
    render(table({ rows: [], empty: 'No orders yet' }));
    expect(screen.getByText('No orders yet')).toBeInTheDocument();
  });

  it('does not claim there is nothing while the rows are still loading', () => {
    render(table({ rows: [], loading: true, empty: 'No orders yet' }));
    expect(screen.queryByText('No orders yet')).not.toBeInTheDocument();
  });

  it('offers the way back when filters match nothing', async () => {
    const clear = vi.fn();
    render(table({
      rows: [],
      empty: <EmptyState title="No orders match" action={<button type="button" onClick={clear}>Show all orders</button>} />,
    }));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Show all orders' }));
    expect(clear).toHaveBeenCalledOnce();
  });
});
