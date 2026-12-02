import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../testing/testUtils';
import PaginateControl from './PaginateControl';

type Props = React.ComponentProps<typeof PaginateControl>;

const renderControl = (overrides: Partial<Props> = {}) => {
    const onPageChange = vi.fn();
    const onPreviousPage = vi.fn();
    const onNextPage = vi.fn();
    renderWithProviders(
        <PaginateControl
            currentPage={1}
            totalPages={17}
            hasPreviousPage={false}
            hasNextPage
            onPreviousPage={onPreviousPage}
            onNextPage={onNextPage}
            onPageChange={onPageChange}
            {...overrides}
        />,
    );
    return { onPageChange, onPreviousPage, onNextPage };
};

describe('PaginateControl', () => {
    it('clicking a page number calls onPageChange with that 1-based page', () => {
        // 回归：共享空间弹窗曾只传 onPreviousPage/onNextPage，页码按钮渲染了但没接线
        const { onPageChange } = renderControl();
        fireEvent.click(screen.getByRole('button', { name: '2' }));
        expect(onPageChange).toHaveBeenCalledWith(2);
        fireEvent.click(screen.getByRole('button', { name: '4' }));
        expect(onPageChange).toHaveBeenCalledWith(4);
        expect(onPageChange).toHaveBeenCalledTimes(2);
    });

    it('first / last buttons jump to the boundaries', () => {
        const { onPageChange } = renderControl({
            currentPage: 9,
            hasPreviousPage: true,
        });
        fireEvent.click(screen.getByRole('button', { name: 'First page' }));
        expect(onPageChange).toHaveBeenCalledWith(1);
        fireEvent.click(screen.getByRole('button', { name: 'Last page' }));
        expect(onPageChange).toHaveBeenCalledWith(17);
    });

    it('clamps out-of-range page numbers to [1, totalPages]', () => {
        const { onPageChange } = renderControl({ totalPages: 3 });
        fireEvent.click(screen.getByRole('button', { name: '3' }));
        expect(onPageChange).toHaveBeenCalledWith(3);
    });

    it('previous / next arrows fire both the arrow callback and onPageChange (Mantine contract)', () => {
        // Mantine Pagination.Root：箭头会先调 onPreviousPage / onNextPage，再走 onChange；
        // 调用方应把二者指向同一个 setPage（现有调用方都是），两次设置同值、幂等
        const { onPageChange, onPreviousPage, onNextPage } = renderControl({
            currentPage: 5,
            hasPreviousPage: true,
        });
        // 无 aria-label 的两个按钮就是 Previous / Next（First/Last 都带 aria-label）
        const [previous, next] = screen.getAllByRole('button', { name: '' });
        fireEvent.click(previous);
        expect(onPreviousPage).toHaveBeenCalledTimes(1);
        expect(onPageChange).toHaveBeenLastCalledWith(4);
        fireEvent.click(next);
        expect(onNextPage).toHaveBeenCalledTimes(1);
        expect(onPageChange).toHaveBeenLastCalledWith(6);
    });

    it('typing a page number and pressing Enter calls onPageChange', () => {
        const { onPageChange } = renderControl();
        const input = screen.getByLabelText('Jump to page');
        fireEvent.change(input, { target: { value: '6' } });
        fireEvent.keyDown(input, { key: 'Enter' });
        expect(onPageChange).toHaveBeenCalledWith(6);
    });
});
