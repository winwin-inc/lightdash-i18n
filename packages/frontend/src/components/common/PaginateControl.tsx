import {
    Group,
    NumberInput,
    Pagination,
    Text,
    type GroupProps,
} from '@mantine/core';
import {
    IconChevronLeft,
    IconChevronRight,
    IconChevronsLeft,
    IconChevronsRight,
} from '@tabler/icons-react';
import { useEffect, useState, type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { compactNumberInputStyles } from './Table/paginationCompactStyles';

type PaginateControlProps = GroupProps & {
    currentPage: number;
    totalPages: number;
    onPreviousPage: () => void;
    hasPreviousPage: boolean;
    onNextPage: () => void;
    hasNextPage: boolean;
    /**
     * 1-based page index。**必填**：页码按钮 / 首末页 / 跳转输入框都靠它工作，
     * 只传 onPreviousPage / onNextPage 会让 `Pagination.Items` 渲染出「看着能点、点了没反应」
     * 的页码（共享空间弹窗曾因此无法翻页）。箭头仍走 onPreviousPage / onNextPage。
     */
    onPageChange: (page: number) => void;
    compact?: boolean;
};

const PaginateControl: FC<PaginateControlProps> = ({
    currentPage,
    totalPages,
    onPreviousPage,
    hasPreviousPage,
    onNextPage,
    hasNextPage,
    onPageChange,
    compact = false,
    ...rest
}) => {
    const { t } = useTranslation();
    const safeTotalPages = Math.max(1, totalPages);
    const [draftPage, setDraftPage] = useState<number | ''>(currentPage);

    useEffect(() => {
        setDraftPage(currentPage);
    }, [currentPage]);

    const goToPage = (page: number) => {
        const next = Math.min(Math.max(1, Math.round(page)), safeTotalPages);
        setDraftPage(next);
        if (next !== currentPage) {
            onPageChange(next);
        }
    };

    const commitDraft = () => {
        if (draftPage === '') {
            setDraftPage(currentPage);
            return;
        }
        goToPage(draftPage);
    };

    const pageInput = (
        <NumberInput
            size="xs"
            w={compact ? 36 : 56}
            min={1}
            max={safeTotalPages}
            hideControls
            styles={compact ? compactNumberInputStyles : undefined}
            value={draftPage}
            onChange={(value) => {
                setDraftPage(typeof value === 'number' ? value : '');
            }}
            onBlur={commitDraft}
            onKeyDown={(event) => {
                if (event.key === 'Enter') {
                    commitDraft();
                }
            }}
            aria-label={t('components_common_paginate.jump_to_page')}
        />
    );

    const paginationControls = (
        <Pagination.Root
            size={compact ? 'xs' : undefined}
            total={safeTotalPages}
            value={currentPage}
            siblings={1}
            boundaries={1}
            onChange={goToPage}
            onNextPage={onNextPage}
            onPreviousPage={onPreviousPage}
        >
            <Group spacing={4} noWrap position="center">
                <Pagination.First
                    icon={IconChevronsLeft}
                    disabled={!hasPreviousPage}
                    onClick={() => goToPage(1)}
                    aria-label={t('components_common_paginate.first')}
                />
                <Pagination.Previous
                    icon={IconChevronLeft}
                    disabled={!hasPreviousPage}
                />
                <Pagination.Items />
                <Pagination.Next
                    icon={IconChevronRight}
                    disabled={!hasNextPage}
                />
                <Pagination.Last
                    icon={IconChevronsRight}
                    disabled={!hasNextPage}
                    onClick={() => goToPage(safeTotalPages)}
                    aria-label={t('components_common_paginate.last')}
                />
            </Group>
        </Pagination.Root>
    );

    if (compact) {
        return (
            <Group noWrap spacing={4} align="center" {...rest}>
                {paginationControls}
                <Text color="gray.7" size="xs" m={0} lh={1} sx={{ whiteSpace: 'nowrap' }}>
                    {t('components_common_paginate.go_to_page')}
                </Text>
                {pageInput}
                <Text color="gray.7" size="xs" m={0} lh={1} sx={{ whiteSpace: 'nowrap' }}>
                    {t('components_common_paginate.of_pages', {
                        totalPages: safeTotalPages,
                    })}
                </Text>
            </Group>
        );
    }

    return (
        <Group noWrap spacing="xs" align="center" {...rest}>
            <Text color="gray.7" size="xs" sx={{ whiteSpace: 'nowrap' }}>
                {t('components_common_paginate.page')}
            </Text>
            {pageInput}
            <Text color="gray.7" size="xs" sx={{ whiteSpace: 'nowrap' }}>
                {t('components_common_paginate.of')}{' '}
                <Text span fw={600} color="black">
                    {safeTotalPages}
                </Text>
            </Text>
            {paginationControls}
        </Group>
    );
};

export default PaginateControl;
