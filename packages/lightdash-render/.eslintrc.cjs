module.exports = {
    parserOptions: {
        project: './tsconfig.json',
        createDefaultProgram: true,
    },
    extends: [
        './../../.eslintrc.js',
        'eslint:recommended',
        'airbnb-base',
        'airbnb-typescript/base',
        'prettier',
    ],
    env: {
        node: true,
        es2022: true,
    },
    rules: {
        'no-console': 'off',
        'import/prefer-default-export': 'off',
        'no-restricted-syntax': 'off',
        'no-throw-literal': 'off',
        '@typescript-eslint/no-throw-literal': 'off',
        '@typescript-eslint/no-explicit-any': 'error',
        'import/extensions': [
            'error',
            'ignorePackages',
            {
                js: 'never',
                mjs: 'never',
                ts: 'never',
            },
        ],
        // 深路径导入 @lightdash/common 的叶子模块（见 src/common.ts 头注释），路径里带 .js
        'import/extensions': 'off',
        'import/no-extraneous-dependencies': [
            'error',
            { devDependencies: ['test/**', 'scripts/**'] },
        ],
        // 以下为纯风格规则：按可读性自行取舍，不强制
        'no-continue': 'off',
        'no-nested-ternary': 'off',
        'prefer-destructuring': 'off',
        'no-bitwise': 'off',
        radix: 'off',
        'no-undef-init': 'off',
        'no-control-regex': 'off', // markdown 清洗需要匹配 javascript: 里的控制字符
    },
    overrides: [
        {
            files: ['**/*.test.ts', 'test/**/*.ts'],
            rules: {
                '@typescript-eslint/no-floating-promises': 'off',
                'no-await-in-loop': 'off',
                'import/no-extraneous-dependencies': 'off',
            },
        },
    ],
};
